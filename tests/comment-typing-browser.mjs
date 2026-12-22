// Typing in a comment card while the server is still answering. Every case holds the server's
// answer, types, and lets it go: words typed meanwhile stay, with their references, saved draft and
// caret, and only what was sent is cleared. A message being edited outlives the thread's own
// buttons. Isolated fixture, headless, port 0; a fresh board per case.
// ONLY=regex runs the matching cases and SHARD=1/3 every third one. QUIET=ms (for a build expected to
// fail) gives up on a wait once the page has asked the server for nothing for that long.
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
const fixture=await mkdtemp(path.join(os.tmpdir(),'tinka-comment-typing-')),evidence=process.env.TINKA_EVIDENCE_DIR||null;if(evidence)await mkdir(evidence,{recursive:true});
const AGENT={id:'design-agent',label:'Design agent',kind:'agent'},MOD=process.platform==='darwin'?'Meta':'Control';
let server,browser,config,port;const results=[];
const op=async(type,data)=>(await applyOperation(config,{type,...data})).result;
const threads=async boardId=>(await listFeedback(config,{boardId,includeBodies:true})).threads;
const thread=async threadId=>(await listFeedback(config,{threadId,includeBodies:true})).threads[0];
const QUIET=Number(process.env.QUIET)||0;let calls=0,called=0;
const until=async(what,fn,ms=4000)=>{const start=Date.now();let last;while(Date.now()-start<ms&&!(QUIET&&!calls&&Date.now()-Math.max(start,called)>QUIET)){try{last=await fn();if(last)return last;}catch(e){last=e.message;}await new Promise(r=>setTimeout(r,40));}throw Error(`${what}: not within ${Date.now()-start} ms (last: ${last})`);};
async function run(name,body,{width=1280,height=800}={}){
  const id=(await op('createBoard',{title:name.slice(0,60)})).boardId,poster=await op('createItem',{boardId:id,item:{title:'Poster'},placement:{x:0,y:0,width:240,height:180}});
  await op('createItem',{boardId:id,item:{title:'Second'},placement:{x:0,y:260,width:240,height:180}});
  const phone=width<600,context=await browser.newContext({viewport:{width,height},reducedMotion:'reduce',...(phone?{hasTouch:true,isMobile:true}:{})}),page=await context.newPage(),errors=[];
  page.setDefaultTimeout(4000);page.on('pageerror',e=>errors.push(e.message));calls=0;
  const api=r=>new URL(r.url()).pathname.startsWith('/api/')&&r.resourceType()!=='eventsource';
  page.on('request',r=>{if(api(r)){calls++;called=Date.now();}});for(const end of ['requestfinished','requestfailed'])page.on(end,r=>{if(api(r)){calls=Math.max(0,calls-1);called=Date.now();}});
  const card=page.locator('.ct-card'),reply=card.locator('.ct-foot .ct-composer'),edit=card.locator('.ct-edit'),keys=page.keyboard,t={page,id,card,reply,edit,phone,poster,context,
    msgs:()=>card.locator('.ct-msg').count(),chip:()=>card.locator('.ct-state').textContent(),note:()=>card.locator('.ct-status').textContent(),
    // A box: its text, chips, caret and focus. `before` is the text up to the caret.
    box:(at=reply)=>at.evaluate(el=>{const s=getSelection(),r=document.createRange(),text=v=>v.replace(/\u00a0/g,' ');r.selectNodeContents(el);const inside=s.rangeCount&&el.contains(s.focusNode);if(inside)r.setEnd(s.focusNode,s.focusOffset);return {text:text(el.textContent),chips:el.querySelectorAll('.cref').length,before:inside?text(r.toString()):null,focused:document.activeElement===el};}),
    drafts:()=>page.evaluate(()=>{const key=Object.keys(sessionStorage).find(k=>k.endsWith('/comment-card-drafts'));return Object.fromEntries(Object.entries(JSON.parse(key?sessionStorage.getItem(key):'{}')).map(([k,v])=>[k,{text:v.text,refs:v.refs.length}]));}),
    compose:async text=>{const box=await page.locator(`[data-placement="${poster.placementIds[0]}"]`).boundingBox();await page.evaluate(()=>document.activeElement?.blur());await keys.press('c');await page.mouse.click(box.x+box.width/2,box.y+box.height/2);await card.waitFor();await keys.type(text);},
    me:()=>page.evaluate(()=>({...JSON.parse(localStorage.getItem(Object.keys(localStorage).find(k=>k.endsWith('/feedback-actor')))),kind:'human'})),
    // A thread by the person, made on the server, with its card open and the reply box focused.
    start:async(text='A thread')=>{const threadId=(await op('addComment',{boardId:id,anchor:{kind:'point',placementId:poster.placementIds[0],x:20,y:20,relative:{x:.1,y:.1}},author:await t.me(),to:{kind:'agent'},body:text})).threadId;await t.open(threadId);return threadId;},
    open:async threadId=>{await page.evaluate(threadId=>{location.hash='';location.hash=`#comments/${threadId}`;},threadId);await page.locator(`.ct-card[data-comment-card="${threadId}"] .ct-state`).waitFor();await until('focus in the reply box',async()=>(await t.box()).focused);},
    ref:async name=>{await keys.type(`@${name}`);await page.locator('.cref-picker').waitFor();await keys.press('Enter');},
    send:()=>phone?card.locator('[data-act=post]').click():keys.press(`${MOD}+Enter`),
    act:name=>card.locator(`[data-act=${name}]`).first().evaluate(el=>{el.focus();el.click();}),
    end:()=>reply.evaluate(el=>{const r=document.createRange();r.selectNodeContents(el);r.collapse(false);const s=getSelection();s.removeAllRanges();s.addRange(r);}),
    closeCard:async()=>{await keys.press('Escape');await until('closed',async()=>await card.count()===0);},
    // Starts one thread read (an agent's reply asks for it) and holds it; later reads go through.
    holdRead:async threadId=>{let go,held=0;const gate=new Promise(r=>{go=r;});await page.route('**/api/feedback?threadId*',async r=>{if(!held++)await gate;await r.continue().catch(()=>{});});await op('replyComment',{threadId,author:AGENT,body:'Meanwhile.'});await until('a read to start',()=>held);return go;},
    // Holds each write until go(). `how`: "before" the server has it, "after" it is saved, or a failure.
    // go() waits until the held write has been answered: a route removed earlier would let it through.
    hold:async(how='before')=>{let go,open=false;const gate=new Promise(r=>{go=r;}),running=[],h={count:0,go:async()=>{open=true;go();await Promise.all(running);}};
      const answer=async r=>{const saved=how==='after'||how==='lost'?await r.fetch():null;
        // Another writer came first and the page has not heard yet: nothing was saved, and the page sends it again.
        if(saved?.status()===409&&/WORKSPACE_REVISION_CHANGED/.test(await saved.text()))return r.fulfill({response:saved});
        h.count++;h.ready=true;await gate;
        if(how==='refused')return r.fulfill({status:400,contentType:'application/json',body:'{"error":"Refused for the test."}'});
        if(how==='offline'||how==='lost')return r.abort();return saved?r.fulfill({response:saved}):r.continue();};
      await page.route('**/api/operations',r=>{if(open||!/Comment/.test(r.request().postData()||''))return r.fallback();const done=answer(r).catch(e=>{if(!page.isClosed()&&!h.leaving)errors.push(`held write: ${e.message.split('\n')[0]}`);});running.push(done);return done;});h.sent=()=>until('the write to leave',()=>h.ready);return h;},
  };
  try{
    await page.goto(`http://127.0.0.1:${port}/boards/${id}/`);await page.locator('.workspace-card').first().waitFor();await page.waitForSelector('.comment-pins',{state:'attached'});await page.waitForTimeout(500);
    await body(t);assert.deepEqual(errors,[],'page errors');results.push({name,pass:true});
  }catch(e){results.push({name,pass:false,error:String(e.message).split('\n').filter(Boolean).slice(0,7).join(' | ')});if(evidence)await page.screenshot({path:path.join(evidence,`FAIL-${results.length}.png`)}).catch(()=>{});}
  finally{await page.unrouteAll({behavior:'ignoreErrors'}).catch(()=>{});await context.close();}
}
try{
  const file=path.join(fixture,'local/config.json');await main(['init','--config',file,'--boards',path.join(fixture,'boards'),'--label','Comment typing']);config=await loadConfig(file);
  server=await listen(config,{port:0});port=server.address().port;
  browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_EXECUTABLE?{executablePath:process.env.CHROMIUM_EXECUTABLE}:{})});
  const cases=[];const add=(...args)=>cases.push(args);
  for(const size of [{},{width:390,height:780}]){
    const at=size.width?'phone':'desktop';
    add(`${at}: words typed while a reply is sending stay, and only what was sent goes`,async t=>{
      const id=await t.start();await t.page.keyboard.type('Like ');await t.ref('post');await t.page.keyboard.type('here');const h=await t.hold();await t.send();await h.sent();
      if(t.phone)await t.reply.evaluate(el=>el.focus());
      await t.page.keyboard.type(' and also ');await t.ref('seco');await t.page.keyboard.type('tail');await h.go();
      await until('the reply in the card',async()=>await t.msgs()===2);await t.page.waitForTimeout(250);
      const box=await t.box();assert.match(box.text,/^and also .*Second tail$/);assert.equal(box.chips,1);assert.equal(box.focused,true);assert.equal(box.before,box.text,'caret at the end');
      const saved=(await t.drafts())[`thread:${id}`];assert.match(saved.text,/^and also @.*Second tail$/);assert.equal(saved.refs,1);
      if(evidence)await t.page.screenshot({path:path.join(evidence,`comment-typing-${at}.png`)});
      await t.page.keyboard.type('!');await t.send();await until('the second reply',async()=>(await thread(id)).replies.length===2);
      const [first,second]=(await thread(id)).replies;assert.match(first.body,/^Like @.*Poster here$/);assert.equal(first.refs.length,1);assert.match(second.body,/^and also @.*Second tail!$/);assert.equal(second.refs.length,1);
      await until('an empty box',async()=>(await t.box()).text==='');assert.deepEqual(await t.drafts(),{});
    },size);
    add(`${at}: the same for the first post of a new comment`,async t=>{
      await t.compose('First words');const h=await t.hold();await t.send();await h.sent();if(t.phone)await t.reply.evaluate(el=>el.focus());
      await t.page.keyboard.type(' then ');await t.ref('seco');await t.page.keyboard.type('more');for(let i=0;i<2;i++)await t.page.keyboard.press('ArrowLeft');await h.go();
      await t.card.locator('.ct-state').waitFor();await t.page.waitForTimeout(250);const [made]=await threads(t.id);assert.equal(made.body,'First words');
      const box=await t.box();assert.match(box.text,/^then .*Second more$/);assert.equal(box.chips,1);assert.equal(box.focused,true);assert.equal(box.before,box.text.slice(0,-2),'caret where it was');
      assert.deepEqual(Object.keys(await t.drafts()),[`thread:${made.id}`]);
      assert.equal(await t.reply.getAttribute('aria-label'),'Reply');assert.match(await t.reply.getAttribute('data-placeholder'),/^Reply/);assert.equal(await t.card.locator('[data-act=post]').textContent(),'Reply');assert.equal(await t.card.locator('.ct-for-agent').count(),0);
      await t.send();await until('the reply',async()=>(await thread(made.id)).replies.length===1);assert.match((await thread(made.id)).replies[0].body,/^then @.*Second more$/);assert.equal((await threads(t.id)).length,1);
    },size);
    add(`${at}: Resolve, Reopen, Not yet and Looks good leave a message edit open`,async t=>{
      const id=await t.start('Edit me');await t.act('edit');await t.edit.waitFor();await t.page.keyboard.type(' with ');await t.ref('seco');await t.page.keyboard.type('words');for(let i=0;i<3;i++)await t.page.keyboard.press('ArrowLeft');
      const before=await t.box(t.edit);assert.match(before.text,/^Edit me with .*Second words$/);assert.equal(before.chips,1);
      const press=async(name,status)=>{await t.act(name);await until(`${name}: ${status}`,async()=>(await thread(id)).status===status);await until('the card shows it',async()=>await t.card.getAttribute('data-status')===status);await t.page.waitForTimeout(150);assert.equal(await t.edit.count(),1,`${name} keeps the edit open`);assert.deepEqual(await t.box(t.edit),before,name);};
      const addressed=async()=>{await op('setCommentStatus',{threadId:id,actor:AGENT,status:'addressed'});await t.card.locator('[data-act=not-yet]').waitFor();};
      await press('toggle','resolved');await press('toggle','open');await addressed();await press('not-yet','open');await addressed();await press('looks-good','resolved');
      await t.act('edit-save');await until('saved',async()=>/^Edit me with @.*Second words$/.test((await thread(id)).body));assert.equal((await thread(id)).refs.length,1);await until('the edit closed',async()=>await t.edit.count()===0);
    },size);
  }
  add('sent words changed while sending: the box is left as it is',async t=>{
    const id=await t.start();await t.page.keyboard.type('Make it blue');let h=await t.hold();await t.send();await h.sent();
    for(let i=0;i<4;i++)await t.page.keyboard.press('Backspace');await t.page.keyboard.type('green');await h.go();await until('sent',async()=>await t.msgs()===2);await t.page.waitForTimeout(250);
    let box=await t.box();assert.equal(box.text,'Make it green');assert.equal(box.before,'Make it green');assert.equal((await t.drafts())[`thread:${id}`].text,'Make it green');
    // Selected and typed over with the same first letters: still the person's own new words.
    h=await t.hold();await t.send();await h.sent();await t.page.keyboard.press(`${MOD}+a`);await t.page.keyboard.type('Make it green again');await h.go();await until('sent',async()=>await t.msgs()===3);await t.page.waitForTimeout(250);
    assert.equal((await t.box()).text,'Make it green again');assert.deepEqual((await thread(id)).replies.map(r=>r.body),['Make it blue','Make it green']);
  });
  add('a send that fails loses nothing, and posts once when tried again',async t=>{
    const id=await t.start();await t.page.keyboard.type('Keep me');
    for(const [how,says] of [['refused',/Refused/],['offline',/fetch/i]]){const h=await t.hold(how);await t.send();await h.sent();await t.page.keyboard.type(` ${how}`);await h.go();await until('the failure',async()=>says.test(await t.note()));await t.page.waitForTimeout(150);}
    const box=await t.box();assert.equal(box.text,'Keep me refused offline');assert.equal(box.before,box.text);assert.equal((await t.drafts())[`thread:${id}`].text,box.text);assert.equal((await thread(id)).replies.length,0);
    await t.send();await until('posted',async()=>await t.msgs()===2);await until('empty',async()=>(await t.box()).text==='');assert.deepEqual((await thread(id)).replies.map(r=>r.body),[box.text]);
  });
  add('saved, but the answer is lost: a later update clears what was sent, not what followed',async t=>{
    const id=await t.start();await t.page.keyboard.type('Arrived');const h=await t.hold('lost');await t.send();await h.sent();await t.page.keyboard.type(' next');await h.go();
    await t.page.waitForTimeout(400);await op('replyComment',{threadId:id,author:AGENT,body:'Seen.'});await until('both messages',async()=>await t.msgs()===3);await t.page.waitForTimeout(150);assert.equal((await t.box()).text.trim(),'next');assert.equal(await t.note(),'','no error for a reply that arrived');assert.equal((await thread(id)).replies.length,2);
  });
  add('a read already running shows the reply before the answer comes: later words stay',async t=>{
    // Board updates wait for a pending write, so the read has to start before the send.
    const id=await t.start(),read=await t.holdRead(id);await t.page.keyboard.type('Quick');const h=await t.hold('after');await t.send();await h.sent();read();await until('both replies',async()=>await t.msgs()===3);
    assert.equal((await t.box()).text,'','cleared as soon as it shows');await t.page.keyboard.type('after');await h.go();await t.page.waitForTimeout(500);const box=await t.box();assert.equal(box.text,'after');assert.equal(box.before,'after');assert.equal(box.focused,true);assert.equal((await thread(id)).replies.length,2);
  });
  add('pressing send again while it is sending posts once',async t=>{
    const id=await t.start();await t.page.keyboard.type('Once');const h=await t.hold();await t.send();await h.sent();await t.send();await t.act('post');await h.go();await until('posted',async()=>await t.msgs()===2);await t.page.waitForTimeout(400);
    assert.equal(h.count,1);assert.equal((await thread(id)).replies.length,1);const box=await t.box();assert.equal(box.text,'');assert.equal(box.focused,true);
  });
  add('the card closed while sending: its draft keeps only the new words',async t=>{
    const id=await t.start();await t.page.keyboard.type('Sent part');const h=await t.hold();await t.send();await h.sent();await t.page.keyboard.type(' new part');await t.page.keyboard.press('Escape');await until('closed',async()=>await t.card.count()===0);await h.go();
    await until('posted',async()=>(await thread(id)).replies.length===1);await until('the draft',async()=>(await t.drafts())[`thread:${id}`]?.text==='new part');await t.open(id);const box=await t.box();assert.equal(box.text,'new part');
  });
  add('a new comment closed while sending: the new words wait as a reply on it',async t=>{
    await t.compose('Pinned');const h=await t.hold();await t.send();await h.sent();await t.page.keyboard.type(' and more');await t.page.keyboard.press('Escape');await until('closed',async()=>await t.card.count()===0);await h.go();
    const [made]=await until('posted',async()=>{const all=await threads(t.id);return all.length&&all;});await until('the draft',async()=>(await t.drafts())[`thread:${made.id}`]?.text==='and more');assert.equal(Object.keys(await t.drafts()).length,1);assert.equal(made.body,'Pinned');
  });
  add('closed and opened again while sending: not sent twice, and the new words stay',async t=>{
    const id=await t.start();await t.page.keyboard.type('Only once');const h=await t.hold();await t.send();await h.sent();await t.page.keyboard.press('Escape');await until('closed',async()=>await t.card.count()===0);await t.open(id);
    await t.send();await t.page.waitForTimeout(150);await t.end();await t.page.keyboard.type(' plus');await h.go();
    await until('posted',async()=>await t.msgs()===2);await t.page.waitForTimeout(400);assert.deepEqual((await thread(id)).replies.map(r=>r.body),['Only once']);const box=await t.box();assert.equal(box.text,'plus');assert.equal(box.before,'plus');
  });
  add('the page reloaded while sending: what arrived is not offered again',async t=>{
    const id=await t.start();await t.page.keyboard.type('Arrived');const h=await t.hold('after');await t.page.route('**/api/feedback?threadId*',r=>r.abort());await t.send();await h.sent();await t.page.keyboard.type(' then this');await t.page.unroute('**/api/feedback?threadId*');h.leaving=true;
    await t.page.reload();await h.go();await t.page.locator('.workspace-card').first().waitFor();await t.page.waitForTimeout(500);await t.open(id);assert.equal((await t.box()).text,'then this');assert.equal((await thread(id)).replies.length,1);
  });
  add('a reply sent, and words typed, while a message is being edited leave the edit open',async t=>{
    const id=await t.start('Root');await t.act('edit');await t.edit.waitFor();await t.page.keyboard.type(' half done');await t.reply.click();await t.page.keyboard.type('A reply');await t.send();await until('posted',async()=>await t.msgs()===2);await t.page.waitForTimeout(200);
    assert.equal((await t.box(t.edit)).text,'Root half done');const box=await t.box();assert.equal(box.text,'');assert.equal(box.focused,true);assert.equal((await thread(id)).body,'Root');
  });
  add('words typed while a message edit is being saved stay in the edit and can be saved',async t=>{
    const id=await t.start('Root');await t.act('edit');await t.edit.waitFor();await t.page.keyboard.type(' one');let h=await t.hold();await t.page.keyboard.press(`${MOD}+Enter`);await h.sent();await t.page.keyboard.type(' two ');await t.ref('seco');await h.go();
    await until('the first save',async()=>(await thread(id)).body==='Root one');await t.page.waitForTimeout(300);const box=await t.box(t.edit);assert.match(box.text,/^Root one two .*Second/);assert.equal(box.chips,1);assert.equal(box.focused,true);assert.equal(box.before,box.text);
    await t.page.keyboard.press(`${MOD}+Enter`);await until('the second save',async()=>/^Root one two @.*Second$/.test((await thread(id)).body));await until('the edit closed',async()=>await t.edit.count()===0);
  });
  add('the caret stays inside words typed while sending, and after the card reads the thread again',async t=>{
    const id=await t.start();await t.page.keyboard.type('Go');const h=await t.hold();let read;const reads=new Promise(r=>{read=r;});await t.page.route('**/api/feedback?threadId*',async r=>{await reads;await r.continue().catch(()=>{});});
    await t.send();await h.sent();await t.page.keyboard.type(' abcd');for(let i=0;i<2;i++)await t.page.keyboard.press('ArrowLeft');await h.go();await until('the sent words gone',async()=>(await t.box()).text==='abcd');
    await t.page.keyboard.type('X');read();await until('posted',async()=>await t.msgs()===2);await t.page.waitForTimeout(200);await t.page.keyboard.type('Y');
    const box=await t.box();assert.equal(box.text,'abXYcd');assert.equal(box.before,'abXY');assert.equal((await thread(id)).replies[0].body,'Go');
  });
  add('text still being composed (an input method) is not cut off by the answer',async t=>{
    const id=await t.start();await t.page.keyboard.type('Go');const h=await t.hold(),ime=await t.context.newCDPSession(t.page);await t.send();await h.sent();await t.page.keyboard.type(' ');
    await ime.send('Input.imeSetComposition',{text:'かな',selectionStart:2,selectionEnd:2});await h.go();await until('posted',async()=>await t.msgs()===2);await t.page.waitForTimeout(200);await ime.send('Input.insertText',{text:'仮名'});
    await until('only the composed words',async()=>(await t.box()).text==='仮名');assert.equal((await t.drafts())[`thread:${id}`].text,'仮名');assert.equal((await thread(id)).replies.length,1);
  });
  add('pressing Reply while an input method is still composing does not post the sent words again',async t=>{
    const id=await t.start();await t.page.keyboard.type('Go');const h=await t.hold(),ime=await t.context.newCDPSession(t.page);await t.send();await h.sent();await t.page.keyboard.type(' ');
    await ime.send('Input.imeSetComposition',{text:'かな',selectionStart:2,selectionEnd:2});await h.go();await until('posted',async()=>await t.msgs()===2);
    // A press that leaves the composition open, as on a touch keyboard.
    await t.card.locator('[data-act=post]').evaluate(el=>el.click());await t.page.waitForTimeout(400);assert.deepEqual((await thread(id)).replies.map(r=>r.body),['Go']);
    await ime.send('Input.insertText',{text:'仮名'});await until('only the composed words',async()=>(await t.box()).text==='仮名');await t.send();await until('the next reply',async()=>(await thread(id)).replies.length===2);assert.equal((await thread(id)).replies[1].body,'仮名');
  });
  add('refused after the card closed: the words are still in the draft',async t=>{
    const id=await t.start();await t.page.keyboard.type('Not lost');const h=await t.hold('refused');await t.send();await h.sent();await t.page.keyboard.type(' at all');await t.closeCard();await h.go();await t.page.waitForTimeout(300);
    assert.equal((await t.drafts())[`thread:${id}`].text,'Not lost at all');await t.open(id);assert.equal((await t.box()).text,'Not lost at all');await t.send();await until('posted',async()=>await t.msgs()===2);assert.deepEqual((await thread(id)).replies.map(r=>r.body),['Not lost at all']);
  });
  add('refused after the card was closed, opened, added to and closed again: the newer draft stays',async t=>{
    const id=await t.start();await t.page.keyboard.type('Slow');const h=await t.hold('refused');await t.send();await h.sent();await t.closeCard();await t.open(id);await t.end();await t.page.keyboard.type(' plus more');await t.closeCard();await h.go();await t.page.waitForTimeout(300);
    assert.equal((await t.drafts())[`thread:${id}`].text,'Slow plus more');await t.open(id);assert.equal((await t.box()).text,'Slow plus more');
  });
  add('a read that ends after the card closed leaves a newer draft alone',async t=>{
    const id=await t.start(),read=await t.holdRead(id);await t.page.keyboard.type('Sent');const h=await t.hold('after');await t.send();await h.sent();await t.closeCard();await t.open(id);assert.equal((await t.box()).text,'','already on the server');
    await t.page.keyboard.type('newer');await t.closeCard();read();await t.page.waitForTimeout(400);assert.equal((await t.drafts())[`thread:${id}`]?.text,'newer');await h.go();await t.page.waitForTimeout(300);assert.equal((await t.drafts())[`thread:${id}`]?.text,'newer');assert.equal((await thread(id)).replies.length,2);
  });
  add('refused after the card was opened again: the open card says so and can send',async t=>{
    const id=await t.start();await t.page.keyboard.type('Try me');const h=await t.hold('refused');await t.send();await h.sent();await t.closeCard();await t.open(id);await t.send();await until('still sending',async()=>/Still sending/.test(await t.note()));await h.go();
    await until('the failure',async()=>/Refused/.test(await t.note()));assert.equal((await t.box()).text,'Try me');await t.send();await until('posted',async()=>await t.msgs()===2);await t.page.waitForTimeout(200);assert.equal((await t.box()).text,'');assert.equal(await t.note(),'');assert.equal((await thread(id)).replies.length,1);
  });
  add('new lines typed after sending: the next reply starts with its first word',async t=>{
    const id=await t.start();await t.page.keyboard.type('One');const h=await t.hold();await t.send();await h.sent();for(const word of ['Two','Three']){await t.page.keyboard.press('Enter');await t.page.keyboard.type(word);}await h.go();
    await until('sent',async()=>await t.msgs()===2);await t.page.waitForTimeout(250);assert.equal((await t.drafts())[`thread:${id}`].text,'Two\nThree');await t.page.keyboard.type('!');await t.send();await until('the next reply',async()=>(await thread(id)).replies.length===2);assert.deepEqual((await thread(id)).replies.map(r=>r.body),['One','Two\nThree!']);
  });
  add('an edit with a reference saves twice, with words typed during the first save',async t=>{
    const id=await t.start('Root');await t.act('edit');await t.edit.waitFor();await t.page.keyboard.type(' see ');await t.ref('seco');const h=await t.hold();await t.page.keyboard.press(`${MOD}+Enter`);await h.sent();await t.page.keyboard.type('twice');await h.go();
    await until('the first save',async()=>/^Root see @.*Second$/.test((await thread(id)).body));await until('the card says so',async()=>/not saved yet/.test(await t.note()));await t.page.keyboard.press(`${MOD}+Enter`);
    await until('the second save',async()=>/^Root see @.*Second twice$/.test((await thread(id)).body));await until('the edit closed',async()=>await t.edit.count()===0);assert.equal((await thread(id)).refs.length,1);
  });
  const only=process.env.ONLY;
  const [part,parts]=(process.env.SHARD||'1/1').split('/').map(Number);
  for(const args of cases.filter(args=>!only||new RegExp(only).test(args[0])).filter((_,i)=>i%parts===part-1))await run(...args);
}finally{await browser?.close();if(server)await closeAppServer(server);await rm(fixture,{recursive:true,force:true,maxRetries:5,retryDelay:100});}
for(const r of results)console.log(`${r.pass?'PASS':'FAIL'}  ${r.name}${r.error?'  -- '+r.error:''}`);
const failed=results.filter(r=>!r.pass).length;console.log(JSON.stringify({passed:results.length-failed,failed}));
process.exit(failed?1:0);
