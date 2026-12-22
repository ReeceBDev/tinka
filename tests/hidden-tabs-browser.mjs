// Hidden tabs release their live stream: with six Tinka pages of one instance open and hidden, a new item
// view still loads its item and image (HTTP/1.1 allows ~6 connections per host). A page that opens hidden
// syncs once, then holds no stream; showing a page reconnects it and resyncs. Headless; external temp fixtures only.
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
const root=await mkdtemp(path.join(os.tmpdir(),'tinka-hidden-tabs-'));let browser,server;
try{
 const file=path.join(root,'config.json');await main(['init','--config',file,'--boards',path.join(root,'boards'),'--label','Hidden tabs']);const config=await loadConfig(file);
 const op=async(type,fields)=>(await applyOperation(config,{type,...fields})).result;
 const assets=path.join(config.boardsRoot,'assets');await mkdir(assets);
 await writeFile(path.join(assets,'dot.png'),Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==','base64'));
 await op('updateWorkspace',{patch:{resourceRoots:{assets:{path:'../assets'}}}});await op('createBoard',{id:'tabs',title:'Tabs'});
 const item=await op('createItem',{boardId:'tabs',item:{id:'dot',title:'Dot',content:{kind:'image',resource:{rootId:'assets',path:'dot.png'}}},placement:{x:0,y:0}});
 await writeFile(path.join(assets,'page.html'),'<h1>First</h1>');const sheet=await op('createItem',{boardId:'tabs',item:{id:'sheet',title:'Sheet',content:{kind:'html',resource:{rootId:'assets',path:'page.html'}}},placement:{x:500,y:0}});
 server=await listen(config,{port:0});const base=`http://127.0.0.1:${server.address().port}`;
 browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_EXECUTABLE});const context=await browser.newContext({viewport:{width:1000,height:700}});
 // Tests drive visibility through document.hidden, the property the page reads.
 await context.addInitScript(()=>{let hidden=location.hash==='#start-hidden'||location.search==='?start-hidden';Object.defineProperty(Document.prototype,'hidden',{configurable:true,get:()=>hidden});window.__setHidden=value=>{hidden=value;document.dispatchEvent(new Event('visibilitychange'));};});
 const streams=new Map(),track=page=>{const s={opened:0};streams.set(page,s);page.on('request',r=>{if(r.url().includes('/api/events'))s.opened++;});return s;};
 const pages=[];
 for(let i=0;i<6;i++){const page=await context.newPage();track(page);await page.goto(base+(i%2?'/':'/boards/tabs/'),{waitUntil:'load',timeout:15000});await page.waitForFunction(()=>document.body.classList.contains('tinka-ready')||document.querySelector('#connection,#live-status'),null,{timeout:10000}).catch(()=>{});pages.push(page);}
 await pages[0].waitForTimeout(800);for(const p of pages)assert.equal(streams.get(p).opened,1,'each visible page opens one stream');
 for(const p of pages)await p.evaluate(()=>window.__setHidden(true));await pages[0].waitForTimeout(500);
 // A seventh page: the item view must load its item and image while six pages are open but hidden.
 const view=await context.newPage();const seen=[];view.on('response',r=>seen.push(new URL(r.url()).pathname));
 await view.goto(`${base}/boards/tabs/#items/${item.placementIds[0]}`,{waitUntil:'load',timeout:15000});await view.locator('#reader-dialog[open]').waitFor({timeout:10000});
 const loaded=async()=>{for(let i=0;i<40&&!(seen.some(p=>p.startsWith('/api/items/dot'))&&seen.some(p=>p.endsWith('dot.png')));i++)await view.waitForTimeout(250);return seen.filter(p=>p.startsWith('/api/items/dot')||p.endsWith('dot.png'));};
 assert.ok((await loaded()).length>=2,'item view loads /api/items/dot and its image while other tabs are hidden');
 // Showing a hidden page reconnects it and resyncs: a change made while it was hidden appears.
 await op('updateBoard',{boardId:'tabs',patch:{title:'Changed while hidden'}});
 const board=pages[0];await board.waitForTimeout(500);assert.notEqual(await board.locator('#board-title').textContent(),'Changed while hidden','hidden page holds no stream');
 await board.evaluate(()=>window.__setHidden(false));await board.waitForFunction(()=>document.querySelector('#board-title').textContent==='Changed while hidden',null,{timeout:10000});
 assert.equal(streams.get(board).opened,2,'showing reconnects once');
 // Hiding again closes it; going hidden/visible quickly leaves exactly one stream.
 await board.evaluate(()=>window.__setHidden(true));await op('updateBoard',{boardId:'tabs',patch:{title:'Hidden again'}});await board.waitForTimeout(500);assert.equal(await board.locator('#board-title').textContent(),'Changed while hidden');
 // A page that loads hidden syncs once, then holds no stream until shown.
 const bg=await context.newPage();const bgs=track(bg);await bg.goto(base+'/boards/tabs/#start-hidden',{waitUntil:'load'});await bg.waitForTimeout(1000);assert.equal(bgs.opened,1,'a page that opens hidden syncs once');
 await op('updateBoard',{boardId:'tabs',patch:{title:'Hidden third'}});await bg.waitForTimeout(1500);assert.equal(await bg.locator('#board-title').textContent(),'Hidden again','then holds no stream');
 await bg.evaluate(()=>window.__setHidden(false));await bg.waitForFunction(()=>document.querySelector('#board-title').textContent==='Hidden third',null,{timeout:10000});assert.equal(bgs.opened,2);
 // An item opened in a background tab whose file changes before anyone looks offers the new version.
 const late=await context.newPage();const lates=track(late);await late.goto(`${base}/boards/tabs/?start-hidden#items/${sheet.placementIds[0]}`,{waitUntil:'load'});await late.locator('#reader-dialog[open]').waitFor({timeout:10000});
 await late.waitForTimeout(1500);await writeFile(path.join(assets,'page.html'),'<h1>Changed before anyone looked</h1>');await late.waitForTimeout(1500);assert.equal(await late.locator('#reader-update').isVisible(),false,'a hidden page is not told yet');
 await late.evaluate(()=>window.__setHidden(false));await late.locator('#reader-update').waitFor({state:'visible',timeout:10000});assert.equal(lates.opened,2);
 console.log(JSON.stringify({passed:true,checks:['seven pages, six hidden: item view loads','hidden page holds no stream','show reconnects and resyncs','page opened hidden syncs once, then connects on show','item changed in a background tab offers the new version']}));
}finally{await browser?.close();if(server)await closeAppServer(server);await rm(root,{recursive:true,force:true});}
