// Headless checks that a board opens where this person left it. The clock is moved by dating
// the kept note back. External temporary fixtures only.
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {main} from '../cli.mjs';
import {loadConfig} from '../lib/config.mjs';
import {applyOperation} from '../lib/workspace.mjs';
import {listen,closeAppServer} from '../server.mjs';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE?pathToFileURL(process.env.PLAYWRIGHT_MODULE).href:'playwright');
// It is about noon here whenever this runs, so "2 hours ago" is never yesterday.
{const ahead=12-new Date().getUTCHours();process.env.TZ=`Etc/GMT${ahead>0?'-':'+'}${Math.abs(ahead)}`;}
const root=await mkdtemp(path.join(os.tmpdir(),'tinka-place-'));
const evidence=process.env.TINKA_EVIDENCE_DIR||await mkdtemp(path.join(os.tmpdir(),'tinka-place-evidence-'));await mkdir(evidence,{recursive:true});
let server,browser;const errors=[];
try{
 const file=path.join(root,'config.json');await main(['init','--config',file,'--boards',path.join(root,'boards'),'--label','Glade study']);const config=await loadConfig(file);
 const op=async(type,fields)=>(await applyOperation(config,{type,...fields})).result;
 const note=async(boardId,title,x,y,createdAt)=>(await op('createItem',{boardId,item:{title,...(createdAt?{createdAt}:{}),content:{kind:'note',text:`${title}. A few words to read.`}},placement:{x,y,width:320,height:240}})).placementIds[0];
 await op('createBoard',{id:'glade',title:'Glade'});await op('createBoard',{id:'other',title:'Other'});await note('other','Elsewhere',0,0);
 const ids=[];for(let i=0;i<24;i++)ids.push(await note('glade',`Note ${i}`,(i%4)*420,Math.floor(i/4)*640,'2026-11-01T09:00:00.000Z'));
 server=await listen(config,{port:0});const base=`http://127.0.0.1:${server.address().port}`;
 browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_EXECUTABLE?{executablePath:process.env.CHROMIUM_EXECUTABLE}:{})});
 const context=await browser.newContext({viewport:{width:1440,height:900},colorScheme:'light',reducedMotion:'reduce'});
 const tab=async()=>{const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));return page;};
 let page=await tab();
 const open=async(url='/boards/glade/')=>{await page.goto(base+url);await page.locator('#live-status.live-indicator').waitFor({state:'attached'});await page.waitForTimeout(150);};
 // Where a card stands from the middle of the window, and how close the view is.
 const at=id=>page.evaluate(id=>{const r=document.querySelector(`[data-placement="${id}"]`).getBoundingClientRect(),v=document.getElementById('viewport').getBoundingClientRect();return [r.left-(v.left+v.width/2),r.top-(v.top+v.height/2),r.width].map(Math.round);},id);
 const same=async(id,before,message)=>{const now=await at(id);assert.ok(now.every((n,i)=>Math.abs(n-before[i])<=2),`${message}: ${now} against ${before}`);};
 const kept=(id='glade')=>page.evaluate(id=>JSON.parse(localStorage.getItem(Object.keys(localStorage).find(k=>k.endsWith(`/${id}/place`)))||'null'),id);
 const later=(ms,patch={})=>page.evaluate(([ms,patch])=>{const key=Object.keys(localStorage).find(k=>k.endsWith('/glade/place')),n=JSON.parse(localStorage.getItem(key));localStorage.setItem(key,JSON.stringify({...n,at:n.at-ms,...patch}));},[ms,patch]);
 const line=()=>page.locator('#place-line').evaluate(el=>el.hidden?null:el.innerText.replace(/\s+/g,' ').trim());
 const press=act=>page.locator(`#place-line [data-place="${act}"]`).click();
 const wander=async(dx,dy)=>{await page.mouse.move(700,500);await page.mouse.wheel(dx,dy);await page.waitForTimeout(80);};
 const away=async()=>{await page.goto(base+'/');};

 // Another place, another size. After Home, a reload and a new tab it is the same thing at the same size.
 await open();assert.equal(await line(),null,'A first visit says nothing');const start=await at(ids[0]);
 await wander(300,1400);await page.keyboard.down('Control');await page.mouse.wheel(0,-40);await page.keyboard.up('Control');await page.waitForTimeout(700);
 const place=await at(ids[17]);
 await away();await open();await same(ids[17],place,'After Home');assert.equal(await line(),null,'Coming straight back says nothing');
 await page.reload();await page.locator('#live-status.live-indicator').waitFor({state:'attached'});await same(ids[17],place,'After a reload');
 await page.close();page=await tab();await open();await same(ids[17],place,'In a new tab');
 // A smaller window: the same thing in the middle, the same size.
 await page.setViewportSize({width:1000,height:700});await away();await open();await same(ids[17],place,'In a smaller window');
 await page.setViewportSize({width:1440,height:900});

 // Two days later, nothing new: one line, gone at the first move.
 await away();await later(49*3600e3);await open();
 assert.match(await line(),/^You were here .+ Start of the board$/);assert.doesNotMatch(await line(),/new since/);await same(ids[17],place,'Two days later');
 await press('start');const first=await at(ids[0]);assert.ok(first[0]!==place[0]&&first[2]===start[2],'The start, at its own size');await press('back');await page.waitForTimeout(200);await same(ids[17],place,'Back from the start');
 await page.waitForTimeout(600);await away();await later(49*3600e3);await open();assert.ok(await line());await wander(0,4);assert.equal(await line(),null,'Gone at the first move');await wander(0,-4);await page.waitForTimeout(600);

 // While away an agent adds eight things, some to the left and above. Nothing moves and the count is right.
 await away();await later(2*3600e3);
 const fresh=[];for(let i=0;i<8;i++)fresh.push(await note('glade',`New ${i}`,i<4?-900+i*10:2400,i<4?-700-i*300:i*300));
 await open();await same(ids[17],place,'After things were added');
 assert.match(await line(),/^You were here 2 hours ago 8 new since Start of the board$/);
 await page.screenshot({path:path.join(evidence,'place-line.png')});
 // A glance in between makes nothing old.
 await page.evaluate(()=>{const key=Object.keys(localStorage).find(key=>key.endsWith('/glade/place')),note=JSON.parse(localStorage[key]);localStorage[key]=JSON.stringify({...note,read:note.at});});
 await page.mouse.move(500,400);await page.mouse.move(520,410);await page.waitForTimeout(700);const glanced=await kept();assert.ok(glanced.at-glanced.read>3600e3,'A glance is not reading');
 await away();await open();assert.match(await line(),/^You were here 2 hours ago 8 new since/);
 await page.evaluate(()=>{const key=Object.keys(localStorage).find(key=>key.endsWith('/glade/place')),{read,...note}=JSON.parse(localStorage[key]);localStorage[key]=JSON.stringify(note);});
 // What is new, and back to your place in one press.
 await press('fresh');await page.waitForTimeout(200);assert.match(await line(),/Back to where you were/);
 for(const id of [fresh[0],fresh[7]]){const seen=await page.locator(`[data-placement="${id}"]`).evaluate(el=>{const r=el.getBoundingClientRect();return r.right>0&&r.left<innerWidth&&r.bottom>52&&r.top<innerHeight;});assert.ok(seen,'New things are in view');}
 await press('back');await page.waitForTimeout(200);await same(ids[17],place,'Back from what is new');assert.equal(await line(),null);
 await page.waitForTimeout(600);

 // Your own additions are never new.
 await page.keyboard.press('Escape');await page.locator('#workspace-add').click();
 await page.keyboard.press('Escape');
 const own=await page.evaluate(async()=>{const c=await (await fetch('/api/config')).json(),b=await (await fetch('/api/boards/glade')).json();return {ws:c.workspaceId,revision:b.revision};});assert.ok(own.ws);
 await page.evaluate(()=>navigator.clipboard?.writeText?.('').catch(()=>{}));
 await page.locator(`[data-placement="${ids[17]}"]`).click({modifiers:['Shift'],position:{x:60,y:12}});await page.keyboard.press('Control+d');await page.keyboard.press('Meta+d');await page.waitForFunction(()=>document.querySelectorAll('.workspace-card').length>32);await page.waitForTimeout(600);
 const count=await page.locator('.workspace-card').count();assert.ok(count>32,'A duplicate was made by hand');
 await page.keyboard.press('Escape');await page.waitForTimeout(600);const here=await at(ids[17]);await away();await open();assert.equal(await line(),null,'Nothing you added is new');await same(ids[17],here,'After adding');

 // A link to one thing wins; a glance there keeps your place, and one press returns to it.
 await open(`/boards/glade/?reveal=${ids[0]}`);const target=await at(ids[0]);assert.ok(Math.abs(target[0])<700&&Math.abs(target[1])<420,'The link shows its thing');assert.equal(await line(),'Back to where you were');
 await wander(0,3);await page.waitForTimeout(600);await away();await open();await same(ids[17],here,'A glance at a link keeps your place');
 await away();await open(`/boards/glade/#items/${ids[2]}`);await page.locator('#reader-dialog[open]').waitFor();await page.keyboard.press('Escape');await page.locator('#reader-dialog').waitFor({state:'hidden'});
 await press('back');await page.waitForTimeout(200);await same(ids[17],here,'One press back from a link to an opened Tinka');
 // A link to what was open already, then closed, is no other place: nothing opens again.
 await away();await open();await page.locator(`[data-placement="${ids[20]}"] [data-open]`).first().click();await page.locator('#reader-dialog[open]').waitFor();await page.waitForTimeout(600);await away();
 await open(`/boards/glade/#items/${ids[20]}`);await page.locator('#reader-dialog[open]').waitFor();await page.keyboard.press('Escape');await page.locator('#reader-dialog').waitFor({state:'hidden'});assert.equal(await line(),null);await page.waitForTimeout(600);await away();await open();assert.equal(await page.locator('#reader-dialog').evaluate(el=>el.open),false,'What you closed stays closed');
 // Reading there makes it your place.
 await open(`/boards/glade/?reveal=${ids[0]}`);for(let i=0;i<7;i++){await wander(0,i%2?-6:6);await page.waitForTimeout(1900);}
 await page.waitForTimeout(600);const read=await at(ids[0]);const saved=await kept();assert.ok(saved.read,'Ten seconds is reading');await away();await open();await same(ids[0],read,'Reading at a link makes it your place');

 // What was open is open; Escape steps out of it. A thing that is gone opens nothing.
 await page.locator(`[data-placement="${ids[0]}"] [data-open]`).first().click();await page.locator('#reader-dialog[open]').waitFor();await page.waitForTimeout(600);await away();
 // Opened three days ago stays three days ago: coming back to it is not opening it.
 const opened=change=>page.evaluate(change=>{const key=Object.keys(localStorage).find(k=>k.endsWith('/recent-tinkas')),list=JSON.parse(localStorage[key]);if(change){list[0].at-=change;localStorage[key]=JSON.stringify(list);}return list[0];},change),dated=await opened(3*864e5);
 await open();
 await page.locator('#reader-dialog[open]').waitFor();assert.equal(await page.locator('#reader-name').textContent(),'Note 0');assert.deepEqual(await opened(0),dated);
 await page.keyboard.press('Escape');await page.locator('#reader-dialog').waitFor({state:'hidden'});await page.waitForTimeout(600);await away();await open();assert.equal(await page.locator('#reader-dialog').evaluate(el=>el.open),false);

 // The thing you were at has moved: you go with it.
 await wander(0,2);await page.waitForTimeout(600);const near=(await kept()).near.id;const before=await at(near);await away();
 await op('updatePlacement',{boardId:'glade',placementId:near,patch:{x:5200,y:4100}});await open();await same(near,before,'You go with a thing that moved');
 // Notes that cannot be read, or belong to a board that is gone, stop nothing and say nothing.
 for(const text of ['{','{"at":1,"zoom":"x"}','null',JSON.stringify({at:Date.now(),zoom:1,x:1e9,y:1e9,near:{id:'nothing',dx:0,dy:0},open:{key:'items/nothing'}})]){
  await away();await page.evaluate(text=>{const key=Object.keys(localStorage).find(k=>k.endsWith('/glade/place'));localStorage.setItem(key,text);localStorage.setItem(key.replace('/glade/','/gone/'),text);},text);
  await open();assert.ok(await page.locator('.workspace-card').count()>30);assert.equal(await page.locator('#board-error').isVisible(),false);
 }
 // When nothing can be saved the board still opens.
 const closed=await browser.newContext({viewport:{width:1000,height:700}});await closed.addInitScript(()=>{Storage.prototype.setItem=()=>{throw new DOMException('full','QuotaExceededError');};});
 const bare=await closed.newPage();const bareErrors=[];bare.on('pageerror',e=>bareErrors.push(e.message));await bare.goto(base+'/boards/glade/');await bare.locator('.workspace-card').first().waitFor();assert.deepEqual(bareErrors,[]);

 // Grid keeps the card at the top of its window.
 await page.locator('#board-info-toggle').click();await page.locator('[data-mode="grid"]').click();await page.keyboard.press('Escape');
 await page.mouse.move(700,500);await page.mouse.wheel(0,1100);await page.waitForTimeout(700);const row=await at(ids[12]);await away();await open();await same(ids[12],row,'In Grid');
 assert.deepEqual(errors,[]);
 console.log(`Kept place checks passed. Evidence: ${evidence}`);
}finally{await browser?.close();if(server)await closeAppServer(server);await rm(root,{recursive:true,force:true});}
