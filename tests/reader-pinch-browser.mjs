// Headless check: who gets a pinch (or ⌘/Ctrl-scroll) over an opened Tinka. A page that handles
// it itself, by preventing it, keeps it and the opened page stays put; any other page is zoomed
// by Tinka about the pointer. Neither ever magnifies the browser's own page. Wheel and trackpad
// pinch take Chromium's real input route; Safari's gesture events are simulated. External fixtures only.
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {main} from '../cli.mjs';
import {loadConfig} from '../lib/config.mjs';
import {applyOperation} from '../lib/workspace.mjs';
import {listen,closeAppServer} from '../server.mjs';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE?pathToFileURL(process.env.PLAYWRIGHT_MODULE).href:'playwright');
// A made-up page with a zoom of its own: `listen` says how it hears the wheel.
const zoomable=(listen,body='')=>`<!doctype html><meta charset="utf-8"><style>html,body{margin:0;height:100%}#area{position:absolute;inset:0;background:#dfe6d2}#side{position:absolute;left:0;top:0;bottom:0;width:240px;background:#f3eee2}</style>
<div id="area"></div>${body}<script>window.own=1;const area=document.getElementById('area');
const zoom=e=>{if(!(e.ctrlKey||e.metaKey))return;e.preventDefault();own*=Math.exp(-e.deltaY/100);};${listen}</script>`;
const PAGES={
 plain:'<!doctype html><meta charset="utf-8">'+Array.from({length:120},(_,i)=>`<p>Line ${i+1}</p>`).join(''),
 own:zoomable("area.addEventListener('wheel',zoom,{passive:false});const side=document.getElementById('side');side.addEventListener('wheel',e=>e.stopPropagation());",'<div id="side">A panel that keeps the wheel from the area</div>'),
 document:zoomable("document.addEventListener('wheel',zoom,{passive:false});"),
 late:zoomable("setTimeout(()=>{window.addEventListener('wheel',zoom,{passive:false});window.ready=true;},400);"),
 // Like common chart libraries: at the end of its own zoom it leaves the wheel alone.
 limited:zoomable("area.addEventListener('wheel',e=>{const next=Math.min(2,own*Math.exp(-e.deltaY/100));if(next===own)return;e.preventDefault();own=next;},{passive:false});"),
 swallows:zoomable("area.addEventListener('wheel',e=>e.preventDefault(),{passive:false});"),
 gestures:zoomable("let from=1;area.addEventListener('gesturestart',e=>{e.preventDefault();from=own;});area.addEventListener('gesturechange',e=>{e.preventDefault();own=from*e.scale;});"),
 outer:'<!doctype html><meta charset="utf-8"><style>html,body{margin:0;height:100%}iframe{border:0;width:100%;height:100%;display:block}</style><iframe src="own.html"></iframe>',
 slow:'<!doctype html><meta charset="utf-8"><p>Still loading a picture.</p><img src="slow.png" alt="">',
};
const root=await mkdtemp(path.join(os.tmpdir(),'tinka-reader-pinch-'));
let server,browser,checks=0;const errors=[],failures=[];
// Every case runs, so one report names everything that is wrong.
const ok=(value,message)=>{checks++;if(!value)failures.push(message);};
try{
 const file=path.join(root,'config.json');await main(['init','--config',file,'--boards',path.join(root,'boards'),'--label','Pinch studio']);const config=await loadConfig(file);
 const op=async(type,fields)=>(await applyOperation(config,{type,...fields})).result;
 const assets=path.join(config.boardsRoot,'assets');await mkdir(assets);
 for(const [name,html] of Object.entries(PAGES))await writeFile(path.join(assets,`${name}.html`),html);
 await op('updateWorkspace',{patch:{resourceRoots:{assets:{path:'../assets'}}}});
 await op('createBoard',{id:'pinch',title:'Pinch'});
 const placements={};let x=0;
 for(const name of Object.keys(PAGES)){placements[name]=(await op('createItem',{boardId:'pinch',item:{title:name,content:{kind:'html',resource:{rootId:'assets',path:`${name}.html`}}},placement:{x,y:0,width:720,height:560,presentation:{mode:'panel'}}})).placementIds[0];x+=800;}
 server=await listen(config,{port:0});const base=`http://127.0.0.1:${server.address().port}`;
 browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_EXECUTABLE?{executablePath:process.env.CHROMIUM_EXECUTABLE}:{})});
 const context=await browser.newContext({viewport:{width:1440,height:900},reducedMotion:'reduce'}),page=await context.newPage(),cdp=await context.newCDPSession(page);
 page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/slow.png*',()=>{});
 const content=async()=>{const reader=await (await page.$('#active-reader')).contentFrame();let frame=reader.childFrames()[0];while(frame?.childFrames().length)frame=frame.childFrames()[0];return frame;};
 const state=async()=>({...await page.evaluate(()=>({tinka:new DOMMatrix(getComputedStyle(document.getElementById('reader-plane')).transform).a,browser:visualViewport.scale})),own:await (await content()).evaluate('window.own??1')});
 const open=async(name,ready='document.readyState==="complete"')=>{
  await page.goto('about:blank');await page.goto(`${base}/boards/pinch/#items/${placements[name]}`,{waitUntil:'commit'});await page.locator('#reader-dialog[open]').waitFor();
  await page.waitForFunction(ready=>{try{let frame=document.querySelector('#active-reader').contentDocument.querySelector('iframe').contentWindow;while(frame.frames.length)frame=frame.frames[0];return frame.location.pathname.endsWith('.html')&&frame.eval(ready);}catch{return false;}},ready,{timeout:10000});
  await page.waitForTimeout(700);await page.mouse.move(800,500);await page.mouse.move(804,504);await page.waitForTimeout(60);
 };
 const wheel=async(dy,{key='Control',n=3}={})=>{await page.keyboard.down(key);for(let i=0;i<n;i++)await page.mouse.wheel(0,dy);await page.keyboard.up(key);await page.waitForTimeout(120);};
 const pinch=async(scaleFactor,x=804,y=504)=>{await cdp.send('Input.synthesizePinchGesture',{x,y,scaleFactor,relativeSpeed:800,gestureSourceType:'mouse'});await page.waitForTimeout(150);};
 const gesture=async scales=>{await (await content()).evaluate(scales=>{const at=document.elementFromPoint(600,400)||document.body;for(const [type,scale] of [['gesturestart',1],...scales.map(s=>['gesturechange',s]),['gestureend',scales.at(-1)]])at.dispatchEvent(Object.assign(new Event(type,{bubbles:true,cancelable:true}),{scale,clientX:600,clientY:400}));},scales);await page.waitForTimeout(80);};
 const near=(a,b,within=.02)=>Math.abs(a/b-1)<within,show=s=>JSON.stringify(s);
 const kept=(s,what)=>ok(s.own>1.2&&s.tinka===1&&s.browser===1,`${what}: the page's own zoom moves, alone: ${show(s)}`);
 const zoomed=(s,what)=>ok(s.own===1&&s.tinka>1.2&&s.browser===1,`${what}: Tinka zooms the opened page: ${show(s)}`);

 // (1) A page with a zoom of its own keeps ⌘/Ctrl-scroll and pinch, wherever it listens and however late.
 for(const [name,ready] of [['own'],['document'],['late','window.ready'],['outer']]){
  await open(name,ready);await wheel(-15);kept(await state(),`${name}, Ctrl-scroll`);
  await open(name,ready);await wheel(-15,{key:'Meta'});kept(await state(),`${name}, ⌘-scroll`);
  await open(name,ready);await pinch(1.5);const s=await state();kept(s,`${name}, pinch`);ok(near(s.own,1.5,.05),`${name}: the page gets the pinch at its true size: ${show(s)}`);
 }
 // (2) Any other page is zoomed by Tinka about the pointer, as before.
 await open('plain');await wheel(-15);zoomed(await state(),'plain, Ctrl-scroll');
 await open('plain');await pinch(1.5);const plain=await state();zoomed(plain,'plain, pinch');ok(near(plain.tinka,1.5,.05),`The opened page follows the fingers: ${show(plain)}`);
 // (3) A part of a zooming page that only keeps the wheel to itself is not a zoom: Tinka's, never the browser's.
 await open('own');await pinch(1.5,100,500);zoomed(await state(),'own, pinch over its side panel');
 // (4) A page at the end of its own zoom keeps the rest of that pinch.
 await open('limited');await pinch(4);const limited=await state();ok(limited.own===2&&limited.tinka===1&&limited.browser===1,`A pinch past the page's own limit stays the page's: ${show(limited)}`);
 // (5) A page that takes every wheel without zooming: the header, the pill and the keys still zoom it.
 await open('swallows');await pinch(1.5);const held=await state();ok(held.tinka===1&&held.browser===1,`A page that takes every wheel keeps the pinch: ${show(held)}`);
 await pinch(1.5,700,20);const header=await state();ok(near(header.tinka,1.5,.05)&&header.browser===1,`A pinch over Tinka's header zooms it: ${show(header)}`);
 await page.locator('#reader-zoom-minus').click();await page.waitForTimeout(60);const pill=await state();ok(pill.tinka<header.tinka,`So does the pill: ${show(pill)}`);
 await page.locator('#reader-stage').focus();await page.keyboard.press('+');await page.waitForTimeout(60);ok((await state()).tinka>pill.tinka,'So does the + key');
 // (6) A page still loading (a picture that never arrives) is covered too.
 await open('slow','document.querySelector("p")!==null');await pinch(1.5);zoomed(await state(),'still loading, pinch');
 // (7) Safari's gesture events, simulated: the same rule, following the fingers by ratio.
 await open('gestures');await gesture([1.2,1.5]);kept(await state(),'gestures, Safari pinch');
 await open('plain');await gesture([1.2,1.5]);const safari=await state();ok(near(safari.tinka,1.5),`A Safari pinch over a plain page zooms it: ${show(safari)}`);
 // (8) An open dialog leaves a pinch to the browser; once it closes, pinching out brings the page back.
 await open('plain');await page.locator('#reader-stage').focus();await page.keyboard.press('?');await page.locator('dialog.workspace-dialog[open]').waitFor();
 await pinch(1.5,700,450);ok((await state()).browser>1.4,'A pinch over an open dialog is the browser\'s');
 await page.keyboard.press('Escape');await page.locator('dialog.workspace-dialog[open]').waitFor({state:'detached'});
 await pinch(.5,500,400);const back=await state();ok(near(back.browser,1,.001)&&back.tinka===1,`Pinching out over the opened page undoes it, and only that: ${show(back)}`);
 await pinch(1.5,500,400);ok(near((await state()).tinka,1.5,.05),'The next pinch zooms the opened page again');
 assert.deepEqual(errors,[],'No page errors');checks++;
 assert.deepEqual(failures,[],`${failures.length} of ${checks} checks failed`);
 console.log(`Reader pinch browser checks passed: ${checks}`);
}finally{await browser?.close();if(server)await closeAppServer(server);await rm(root,{recursive:true,force:true});}
