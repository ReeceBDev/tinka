// An open comment card stays live: while its reply box is focused, empty or half
// typed, an agent's status, reply and new items reach the board and the card, and the typed text
// keeps its caret, focus and @ references. Other open editors still hold updates until they
// close. Isolated fixture, headless, port 0; a fresh board per case.
import './helpers/offline.mjs';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {main} from '../cli.mjs';
import {loadConfig} from '../lib/config.mjs';
import {applyOperation} from '../lib/workspace.mjs';
import {listFeedback} from '../lib/feedback.mjs';
import {listen,closeAppServer} from '../server.mjs';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE?pathToFileURL(process.env.PLAYWRIGHT_MODULE).href:'playwright');
const fixture=await mkdtemp(path.join(os.tmpdir(),'tinka-comment-live-')),evidence=process.env.TINKA_EVIDENCE_DIR||null;if(evidence)await mkdir(evidence,{recursive:true});
const AGENT={id:'design-agent',label:'Design agent',kind:'agent'},MOD=process.platform==='darwin'?'Meta':'Control',LIVE=8000;
let server,browser,config,port;const results=[];
const op=async(type,data)=>(await applyOperation(config,{type,...data})).result;
const thread=async threadId=>(await listFeedback(config,{threadId,includeBodies:true})).threads[0];
const until=async(what,fn,ms=LIVE)=>{const start=Date.now();let last;while(Date.now()-start<ms){try{last=await fn();if(last)return Date.now()-start;}catch(e){last=e.message;}await new Promise(r=>setTimeout(r,50));}throw Error(`${what}: not within ${ms} ms (last: ${last})`);};
async function run(name,body,{width=1280,height=800}={}){
  const id=(await op('createBoard',{title:name.slice(0,60)})).boardId,poster=(await op('createItem',{boardId:id,item:{title:'Poster'},placement:{x:0,y:0,width:240,height:180}}));
  await op('createItem',{boardId:id,item:{title:'Second'},placement:{x:0,y:260,width:240,height:180}});
  await op('createDecoration',{boardId:id,decoration:{id:'words',type:'text',text:'Board words',x:300,y:0,width:240,height:80}});
  const phone=width<600,context=await browser.newContext({viewport:{width,height},reducedMotion:'reduce',...(phone?{hasTouch:true,isMobile:true}:{})}),page=await context.newPage(),errors=[];
  // Visibility is driven through document.hidden, the property the page reads.
  await page.addInitScript(()=>{let hidden=false;Object.defineProperty(Document.prototype,'hidden',{configurable:true,get:()=>hidden});window.__hide=value=>{hidden=value;document.dispatchEvent(new Event('visibilitychange'));};});
  page.setDefaultTimeout(6000);page.on('pageerror',e=>errors.push(e.message));
  const card=page.locator('.ct-card'),reply=card.locator('.ct-foot .ct-composer'),t={page,id,card,reply,phone,poster,
    msgs:()=>card.locator('.ct-msg').count(),chip:()=>card.locator('.ct-state').textContent(),onBoard:title=>page.locator('.workspace-card').filter({hasText:title}).count(),
    add:title=>op('createItem',{boardId:id,item:{title},placement:{x:300,y:260+Math.random()*200,width:200,height:150}}),
    agent:(threadId,text,status)=>op('replyComment',{threadId,author:AGENT,body:text,...(status?{status}:{})}),
    // Everything typing depends on: the same box, its text, chips, caret and focus.
    typing:()=>reply.evaluate(el=>{const s=getSelection(),r=document.createRange();r.selectNodeContents(el);if(s.rangeCount&&el.contains(s.focusNode))r.setEnd(s.focusNode,s.focusOffset);return {text:el.textContent,chips:el.querySelectorAll('.cref').length,caret:r.toString().length,selected:s.toString(),focused:document.activeElement===el,sameBox:el===(window.__box||=el),sameCard:el.closest('.ct-card')===(window.__card||=el.closest('.ct-card'))};}),
    compose:async text=>{const box=await page.locator(`[data-placement="${poster.placementIds[0]}"]`).boundingBox();await page.evaluate(()=>document.activeElement?.blur());await page.keyboard.press('c');await page.mouse.click(box.x+box.width/2,box.y+box.height/2);await card.waitFor();await page.keyboard.type(text);},
    post:async text=>{await t.compose(text);await card.locator('[data-act=post]').click();await card.locator('.ct-state').waitFor();await until('focus in the reply box',()=>reply.evaluate(el=>document.activeElement===el));return card.getAttribute('data-comment-card');}};
  try{
    await page.goto(`http://127.0.0.1:${port}/boards/${id}/`);await page.locator('.workspace-card').first().waitFor();await page.waitForSelector('.comment-pins',{state:'attached'});await page.waitForTimeout(900);
    const note=await body(t);assert.deepEqual(errors,[],'page errors');results.push({name,pass:true,note});
  }catch(e){results.push({name,pass:false,error:String(e.message).split('\n').slice(0,6).join(' | ')});if(evidence)await page.screenshot({path:path.join(evidence,`FAIL-${results.length}.png`)}).catch(()=>{});}
  finally{await context.close();}
}
try{
  const file=path.join(fixture,'local/config.json');await main(['init','--config',file,'--boards',path.join(fixture,'boards'),'--label','Comment live']);config=await loadConfig(file);
  server=await listen(config,{port:0});port=server.address().port;
  browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_EXECUTABLE?{executablePath:process.env.CHROMIUM_EXECUTABLE}:{})});
  const cases=[];const add=(...args)=>cases.push(args);
  for(const size of [{},{width:390,height:780}]){
    const at=size.width?'phone':'desktop';
    add(`${at}: empty reply box, the agent's status, new item and reply arrive`,async t=>{
      const id=await t.post('Make it warmer');const times=[];
      await op('setCommentStatus',{threadId:id,actor:AGENT,status:'working'});times.push(await until('status in the card',async()=>await t.chip()==='Agent working'));
      await t.add('Warm poster');times.push(await until('new item on the board',()=>t.onBoard('Warm poster')));
      await t.agent(id,'Added a warm version.','addressed');times.push(await until('reply in the card',async()=>await t.msgs()===2&&await t.chip()==='Addressed · check it'));
      await until('the pin',async()=>await t.page.locator(`[data-comment-pin="${id}"]`).getAttribute('data-status')==='addressed');
      assert.equal(await t.card.locator('[data-act=looks-good]').isVisible(),true);assert.equal((await t.typing()).focused,true);
      if(t.phone)assert.ok(await t.card.evaluate(el=>el.classList.contains('ct-sheet')&&Math.abs(el.getBoundingClientRect().bottom-innerHeight)<1),'bottom sheet');
      return `status, item, reply after ${times.join(', ')} ms`;
    },size);
    add(`${at}: a half-typed reply keeps its text, reference, caret and focus, then sends`,async t=>{
      const id=await t.post('Make it warmer');
      await t.page.keyboard.type('Like @post');await t.page.locator('.cref-picker').waitFor();await t.page.keyboard.press('Enter');await t.page.keyboard.type('but softer');
      for(let i=0;i<4;i++)await t.page.keyboard.press('ArrowLeft');for(let i=0;i<2;i++)await t.page.keyboard.press('Shift+ArrowLeft');
      const before=await t.typing();assert.equal(before.chips,1);assert.equal(before.selected.length,2);
      await op('setCommentStatus',{threadId:id,actor:AGENT,status:'working'});await t.add('Warm poster');await t.agent(id,'Added a warm version.','addressed');
      await until('board and card',async()=>await t.onBoard('Warm poster')&&await t.msgs()===2&&await t.chip()==='Addressed · check it');
      assert.deepEqual(await t.typing(),before);
      if(evidence)await t.page.screenshot({path:path.join(evidence,`comment-live-${at}.png`)});
      await t.page.keyboard.type('X');await t.agent(id,'And a note.');await until('second reply',async()=>await t.msgs()===3);
      await t.page.keyboard.press(`${MOD}+Enter`);await until('posted',async()=>await t.msgs()===4);
      const saved=(await thread(id)).replies.at(-1);assert.equal(saved.author.kind,'human');assert.equal(saved.refs.length,1);assert.match(saved.body,/^Like @.*Poster but .*X/);
      assert.equal(await t.card.locator('.ct-status').textContent(),'','no conflict');assert.equal((await t.typing()).text,'');
    },size);
  }
  add('a button being pressed is not lost, and the update follows it',async t=>{
    const id=await t.post('Press me');await t.page.keyboard.type('half');const box=await t.card.locator('[data-act=toggle]').boundingBox();
    await t.page.mouse.move(box.x+box.width/2,box.y+box.height/2);await t.page.mouse.down();
    await t.agent(id,'Long answer. '.repeat(60));await t.add('While pressed');await until('board',()=>t.onBoard('While pressed'));await t.page.waitForTimeout(400);
    assert.equal(await t.msgs(),1,'the card holds still under the press');await t.page.mouse.up();
    await until('resolved',async()=>(await thread(id)).status==='resolved');await until('the held reply',async()=>await t.msgs()===2&&await t.chip()==='Resolved');assert.equal((await t.typing()).text,'half');
  });
  add('resolved, unpinned or deleted elsewhere: the typed reply stays and still posts',async t=>{
    const id=await t.post('Going away'),root=(await thread(id)).author;await t.page.keyboard.type('still typing');const before=await t.typing();
    await op('setCommentStatus',{threadId:id,actor:root,status:'resolved'});await until('resolved',async()=>await t.chip()==='Resolved');assert.deepEqual(await t.typing(),before);
    await op('remove',{boardId:t.id,placementIds:t.poster.placementIds});await until('target gone',()=>t.card.locator('.ct-detached').count());assert.equal(await t.onBoard('Poster'),0);assert.deepEqual(await t.typing(),before);
    await op('deleteComment',{threadId:id,actor:root});await until('comment deleted',()=>t.card.locator('.ct-gone').count());assert.deepEqual(await t.typing(),before);
    await t.page.keyboard.press(`${MOD}+Enter`);await until('posted',async()=>(await thread(id)).replies.at(-1)?.body==='still typing');
  });
  add('editing your own message survives updates, a deletion and a conflicting edit',async t=>{
    const id=await t.post('First words'),me=(await thread(id)).author;await op('replyComment',{threadId:id,author:me,body:'Mine'});await until('second message',async()=>await t.msgs()===2);
    await t.card.locator('.ct-msg').nth(1).hover();await t.card.locator('.ct-msg').nth(1).locator('[data-act=edit]').click();const edit=t.card.locator('.ct-edit');await t.page.keyboard.type(' plus');
    await t.agent(id,'Meanwhile.');await until('agent reply',async()=>await t.msgs()===3);assert.equal(await edit.textContent(),'Mine plus');assert.equal(await edit.evaluate(el=>document.activeElement===el),true);
    const messageId=(await thread(id)).replies[0].id;await op('editComment',{threadId:id,messageId,actor:me,body:'Changed in another tab'});await t.agent(id,'Again.');await until('later reply',async()=>await t.msgs()===4);
    await t.page.keyboard.press(`${MOD}+Enter`);await until('conflict shown',async()=>/changed elsewhere/.test(await t.card.locator('.ct-status').textContent()));assert.equal((await thread(id)).replies[0].body,'Changed in another tab','not overwritten');assert.equal(await edit.textContent(),'Mine plus');
    await op('deleteComment',{threadId:id,messageId,actor:me});await t.agent(id,'Last.');await until('last reply',async()=>await t.msgs()===5);assert.equal(await edit.textContent(),'Mine plus','the text outlives the message');
  });
  add('a new comment not yet posted: the board stays live and the text stays',async t=>{
    await t.compose('Not posted yet');const before=await t.typing().catch(()=>null);await t.add('Meanwhile');await until('new item',()=>t.onBoard('Meanwhile'));assert.deepEqual(await t.typing(),before);
    // An open @ list stays open and usable.
    await t.page.keyboard.type(' @seco');const list=t.page.locator('.cref-picker');await list.waitFor();await t.add('Later');await until('later item',()=>t.onBoard('Later'));assert.equal(await list.isVisible(),true);
    await t.page.keyboard.press('Enter');const typed=await t.typing();assert.equal(typed.chips,1);assert.match(typed.text,/^Not posted yet .*Second/);
    await t.card.locator('[data-act=post]').click();await t.card.locator('.ct-state').waitFor();assert.equal((await t.msgs()),1);
  });
  add('reading back: an update leaves the scroll where it was',async t=>{
    const id=await t.post('Long thread');for(let i=0;i<8;i++)await t.agent(id,`Reply ${i}. ${'words '.repeat(30)}`);await until('all replies',async()=>await t.msgs()===9);
    const seen=()=>t.card.locator('.ct-msg').nth(3).evaluate(el=>Math.round(el.getBoundingClientRect().top-el.closest('.ct-scroll').getBoundingClientRect().top));
    await t.card.locator('.ct-scroll').evaluate(el=>{el.scrollTop=el.querySelectorAll('.ct-msg')[3].offsetTop-el.offsetTop-10;});const before=await seen();
    await t.agent(id,'New at the end.','question');await until('new reply',async()=>await t.msgs()===10&&await t.chip()==='Agent asks you');assert.ok(Math.abs(await seen()-before)<=1,`moved ${before} -> ${await seen()}`);
    const box=await t.card.boundingBox();assert.ok(box.y>=0&&box.y+box.height<=800,'the card stays on screen');
  });
  add('the card stays off its pin when a new item recentres the board',async t=>{
    const right=await op('createItem',{boardId:t.id,item:{title:'Right one'},placement:{x:860,y:0,width:240,height:180}});await until('there',()=>t.onBoard('Right one'));await t.page.waitForTimeout(600);t.poster.placementIds[0]=right.placementIds[0];
    const id=await t.post('On the right');await t.page.keyboard.type('typing');const pin=()=>t.page.locator(`[data-comment-pin="${id}"]`).boundingBox(),covered=async()=>{const p=await pin(),c=await t.card.boundingBox();return p.x<c.x+c.width&&p.x+p.width>c.x&&p.y<c.y+c.height&&p.y+p.height>c.y;};
    const before=await pin(),was=await t.card.boundingBox();assert.ok(was.x+was.width<=before.x,'starts at the left of its pin');
    await op('createItem',{boardId:t.id,item:{title:'Newest'},placement:{x:1140,y:0,width:240,height:180}});await until('item',()=>t.onBoard('Newest'));await until('the pin moved',async()=>Math.abs((await pin()).x-before.x)>10);
    await t.agent(id,'Added it.','addressed');await until('reply',async()=>await t.msgs()===2);await t.page.waitForTimeout(300);assert.equal(await covered(),false,'the pin is in view');assert.equal((await t.typing()).text,'typing');
  });
  add('small window: updates do not move the card about',async t=>{
    const id=await t.post('Small');await t.page.keyboard.type('typing');for(let i=0;i<4;i++)await t.agent(id,`Reply ${i}. ${'words '.repeat(30)}`);await until('replies',async()=>await t.msgs()===5);await t.page.waitForTimeout(300);
    const at=await t.card.boundingBox();for(let i=5;i<8;i++){await t.agent(id,`Reply ${i}.`,i%2?'question':'addressed');await until('reply',async()=>await t.msgs()===i+1);assert.deepEqual(await t.card.boundingBox(),at,'same place');}
  },{width:780,height:420});
  add('a message edit at the end of a long thread stays in view when a long reply arrives',async t=>{
    const id=await t.post('Long'),me=(await thread(id)).author;for(let i=0;i<4;i++)await t.agent(id,`Reply ${i}. ${'words '.repeat(40)}`);await op('replyComment',{threadId:id,author:me,body:'My last words'});await until('all',async()=>await t.msgs()===6);
    const mine=t.card.locator('.ct-msg').nth(5);await mine.hover();await mine.locator('[data-act=edit]').click();await t.page.keyboard.type(' being edited');await t.card.locator('.ct-scroll').evaluate(el=>{el.scrollTop=el.scrollHeight;});
    const top=()=>t.card.locator('.ct-edit').evaluate(el=>Math.round(el.getBoundingClientRect().top-el.closest('.ct-scroll').getBoundingClientRect().top)),before=await top();assert.ok(before>=0);
    await t.agent(id,`New at the end. ${'words '.repeat(120)}`,'question');await until('new reply',async()=>await t.msgs()===7);await t.page.waitForTimeout(200);assert.ok(Math.abs(await top()-before)<=1,`edit box moved ${before} -> ${await top()}`);
  });
  add('an open @ list in a message edit follows its box',async t=>{
    const id=await t.post('Edit me');await t.card.locator('.ct-msg').first().hover();await t.card.locator('[data-act=edit]').click();await t.page.keyboard.type(' @seco');const list=t.page.locator('.cref-picker');await list.waitFor();
    const y=async()=>(await t.card.locator('.ct-edit').boundingBox()).y,gap=async()=>Math.round((await list.boundingBox()).y-await y()),was=await gap(),from=await y();
    await op('setCommentStatus',{threadId:id,actor:AGENT,status:'working'});await until('status',async()=>await t.chip()==='Agent working');assert.ok(Math.abs(await y()-from)>5,'the box moved');assert.ok(Math.abs(await gap()-was)<=1,`list ${was} -> ${await gap()} from its box`);
    await t.page.keyboard.press('Enter');assert.equal(await t.card.locator('.ct-edit .cref').count(),1);
  });
  add('one failed thread read: the card catches up by itself, once, and never after it closes',async t=>{
    const id=await t.post('Failing read');await t.page.keyboard.type('typing');let reads=0,fail=1;await t.page.route('**/api/feedback?threadId*',route=>++reads<=fail?route.abort():route.continue());
    await t.agent(id,'Done','addressed');await until('caught up',async()=>await t.chip()==='Addressed · check it'&&await t.msgs()===2);assert.equal(reads,2);assert.equal((await t.typing()).text,'typing');
    fail=Infinity;reads=0;await t.agent(id,'Never read');await until('failed and retried',()=>reads===2);await t.page.waitForTimeout(3500);assert.equal(reads,2,'no endless retry');
    reads=0;await t.agent(id,'Closed first');await until('failed',()=>reads===1);await t.page.keyboard.press('Escape');await t.page.waitForTimeout(2500);assert.equal(reads,1,'nothing after closing');
  });
  add('a reconnect brings what was missed into an open card, text intact',async t=>{
    const id=await t.post('Reconnect');await t.page.keyboard.type('half a thought');const before=await t.typing();
    await t.page.evaluate(()=>window.__hide(true));await closeAppServer(server);await t.agent(id,'While you were away.','addressed');await t.add('Missed item');server=await listen(config,{port});
    await t.page.evaluate(()=>window.__hide(false));await until('missed updates',async()=>await t.msgs()===2&&await t.chip()==='Addressed · check it'&&await t.onBoard('Missed item'),9000);assert.deepEqual(await t.typing(),before);
  });
  add('a text block being edited still holds updates, a reconnect included, until it closes',async t=>{
    await t.page.locator('[data-decoration="words"] [data-decoration-label]').dblclick();const field=t.page.getByRole('textbox',{name:'Text block',exact:true});await field.waitFor();await field.fill('Half a sentence');
    await t.add('Held one');await t.page.waitForTimeout(1800);assert.equal(await t.onBoard('Held one'),0,'held');
    await t.page.evaluate(()=>window.__hide(true));await t.add('Held two');await t.page.evaluate(()=>window.__hide(false));await t.page.waitForTimeout(1800);
    assert.equal(await t.onBoard('Held two'),0,'held after a reconnect');assert.equal(await field.inputValue(),'Half a sentence');assert.equal(await field.evaluate(el=>document.activeElement===el),true);
    await t.page.keyboard.press(`${MOD}+Enter`);await until('both applied once it closes',async()=>await t.onBoard('Held one')&&await t.onBoard('Held two'));
  });
  add('Grid by Last changed: updates arrive under an open card, the order waits for it to close',async t=>{
    const id=(await op('addComment',{boardId:t.id,anchor:{kind:'point',placementId:t.poster.placementIds[0],x:20,y:20,relative:{x:.1,y:.1}},author:{id:'human-robin',label:'Robin',kind:'human'},body:'In the Grid'})).threadId;
    await t.page.locator('#board-info-toggle').click();await t.page.locator('[data-mode=grid]').click();await t.page.keyboard.press('Escape');await t.page.locator('[data-grid-sort=changed]').click();
    const order=()=>t.page.locator('.workspace-card').evaluateAll(cards=>cards.map(c=>['Poster','Second','Newer'].find(n=>c.textContent.includes(n)))),first=await order();assert.equal(first.length,2);
    await t.page.evaluate(id=>{location.hash=`#comments/${id}`;},id);await t.card.locator('.ct-state').waitFor();await until('focus',()=>t.reply.evaluate(el=>document.activeElement===el));await t.page.keyboard.type('typing');
    await t.add('Newer');await until('new item in the Grid',()=>t.onBoard('Newer'));await t.page.waitForTimeout(900);assert.deepEqual(await order(),[...first,'Newer'],'nothing moves under the card');assert.equal((await t.typing()).text,'typing');
    await t.page.keyboard.press('Escape');await until('the order follows',async()=>(await order())[0]==='Newer');
  });
  const only=process.env.ONLY;
  for(const args of cases)if(!only||new RegExp(only).test(args[0]))await run(...args);
}finally{await browser?.close();if(server)await closeAppServer(server);await rm(fixture,{recursive:true,force:true,maxRetries:5,retryDelay:100});}
for(const r of results)console.log(`${r.pass?'PASS':'FAIL'}  ${r.name}${r.note?`  (${r.note})`:''}${r.error?'  -- '+r.error:''}`);
const failed=results.filter(r=>!r.pass).length;console.log(JSON.stringify({passed:results.length-failed,failed}));
process.exit(failed?1:0);
