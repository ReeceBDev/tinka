// Words being typed are still there after a reload, a closed tab, a killed browser and beside a
// second tab, wherever a board lets a person type. External fixture; a headless browser only.
import assert from 'node:assert/strict';
import {mkdtemp,rm,readdir,writeFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {main} from '../cli.mjs';
import {loadConfig} from '../lib/config.mjs';
import {applyOperation,getBoardSnapshot} from '../lib/workspace.mjs';
import {createAppServer,closeAppServer} from '../server.mjs';

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE?pathToFileURL(process.env.PLAYWRIGHT_MODULE).href:'playwright');
const fixture=await mkdtemp(path.join(os.tmpdir(),'tinka-typed-')),only=process.env.ONLY,errors=[];
const launch={headless:true,...(process.env.CHROMIUM_EXECUTABLE?{executablePath:process.env.CHROMIUM_EXECUTABLE}:{})};
const until=async(test,what,tries=100)=>{for(let i=0;i<tries;i++){if(await test())return;await new Promise(r=>setTimeout(r,80));}assert.fail(`Did not happen: ${what}`);};
let server,browser,failed=0,passed=0;
try {
  const configFile=path.join(fixture,'local/config.json');
  await main(['init','--config',configFile,'--boards',path.join(fixture,'boards'),'--label','Typed']);
  const config=await loadConfig(configFile);
  server=createAppServer(config);await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const base=`http://127.0.0.1:${server.address().port}`;
  browser=await chromium.launch(launch);
  const options={viewport:{width:1280,height:900},reducedMotion:'reduce'};
  let n=0;
  const run=async(name,test)=>{
    if(only&&!name.includes(only))return;
    const id=`typed-${++n}`,url=`${base}/boards/${id}/`;
    const op=(type,fields={})=>applyOperation(config,{type,boardId:id,...fields});
    await applyOperation(config,{type:'createBoard',id,title:name});
    await op('createDecoration',{decoration:{id:'note',type:'region',shape:'rectangle',text:'Before',color:'palette:gold',x:40,y:40,width:220,height:160}});
    const text=async(deco='note')=>(await getBoardSnapshot(config,id)).decorations.find(d=>d.id===deco)?.text;
    const context=await browser.newContext(options);
    const open=async()=>{const page=await context.newPage();page.on('pageerror',e=>errors.push(`${name}: ${e.message}`));await page.goto(url);await page.locator('[data-decoration="note"]').waitFor();return page;};
    const type=async(page,words,deco='note')=>{
      const box=await page.locator(`[data-decoration="${deco}"]`).boundingBox();
      await page.mouse.dblclick(box.x+box.width/2,box.y+box.height/2);await page.locator('.whiteboard-editor textarea').waitFor();
      await page.keyboard.press('ControlOrMeta+a');await page.keyboard.type(words);await page.waitForTimeout(450);
    };
    try{await test({id,url,op,text,context,open,type});passed++;console.log(`ok   ${name}`);}
    catch(error){failed++;console.log(`FAIL ${name}: ${error.message.split('\n').slice(0,4).join(' | ')}`);}
    await context.close();
  };
  const toast=page=>page.locator('#workspace-toast');

  await run('sticky, reload, undo',async({open,type,text})=>{
    const page=await open();await type(page,'After');assert.equal(await text(),'Before','nothing is saved per key');
    await page.reload();await until(async()=>await text()==='After','words saved after a reload');
    await toast(page).getByText('The words you were typing are back.').waitFor();
    await toast(page).getByRole('button',{name:'Undo'}).click();await until(async()=>await text()==='Before','Undo');
    await page.reload();await page.locator('[data-decoration="note"]').waitFor();await page.waitForTimeout(2000);
    assert.equal(await text(),'Before','undone words stay undone');
  });
  await run('sticky, closed tab, new tab',async({open,type,text})=>{
    const page=await open();await type(page,'Closed');await page.close({runBeforeUnload:false});
    await open();await until(async()=>await text()==='Closed','words back in a new tab');
  });
  await run('reload at once',async({open,type,text})=>{
    const page=await open();await type(page,'Wait');await page.keyboard.type(' now');await page.reload();
    await until(async()=>await text()==='Wait now','the last letters too');
  });
  await run('shape, region, arrow label, text',async({op,open,type,text})=>{
    await op('createDecoration',{decoration:{id:'oval',type:'region',shape:'ellipse',text:'',color:'palette:sage',x:300,y:40,width:200,height:160}});
    await op('createDecoration',{decoration:{id:'words',type:'text',text:'Old text',color:'#38522c',x:40,y:240,width:260,height:80}});
    await op('createDecoration',{decoration:{id:'area',type:'region',text:'Old name',color:'#353a31',x:560,y:40,width:300,height:200}});
    await op('createDecoration',{decoration:{id:'arrow',type:'line',text:'Old label',color:'palette:sage',from:{x:60,y:420},to:{x:500,y:420},endArrow:true,route:'straight'}});
    for(const [deco,words] of [['oval','In a shape'],['words','In a text'],['area','A name'],['arrow','A label']]){
      const page=await open();const target=page.locator(`[data-decoration="${deco}"]`);
      if(deco==='arrow')await page.evaluate(()=>0);
      if(deco==='area'){const label=target.locator('[data-decoration-label]');await label.dblclick();}
      else if(deco==='arrow'){await target.click({position:{x:60,y:(await target.boundingBox()).height/2}});await page.getByRole('button',{name:/Edit arrow label/}).click();}
      else await target.dblclick();
      await page.locator('.whiteboard-editor textarea').waitFor();await page.keyboard.press('ControlOrMeta+a');await page.keyboard.type(words);await page.waitForTimeout(450);
      await page.reload();await until(async()=>await text(deco)===words,`${deco} words back`);await page.close();
    }
  });
  await run('Cancel deletes, Escape keeps',async({open,type,text})=>{
    let page=await open();await type(page,'Dropped');await page.locator('.whiteboard-toolbar').getByRole('button',{name:'Cancel'}).click();
    await page.reload();await page.locator('[data-decoration="note"]').waitFor();await page.waitForTimeout(2000);assert.equal(await text(),'Before');
    await type(page,'Kept');await page.keyboard.press('Escape');await until(async()=>await text()==='Kept','Escape saves');
  });
  await run('changed elsewhere: both kept',async({op,open,type,text})=>{
    const page=await open();await type(page,'Mine');await page.close();
    await op('updateDecoration',{decorationId:'note',patch:{text:'Theirs'}});
    const next=await open();await next.getByText('Text not saved').waitFor();await next.waitForTimeout(300);assert.equal(await text(),'Theirs','nothing overwritten');
    await next.locator('[data-whiteboard-retry]').click();const dialog=next.getByRole('dialog',{name:'Review changed text'});await dialog.waitFor();
    assert.equal(await dialog.getByLabel('Saved text').inputValue(),'Theirs');assert.equal(await dialog.getByLabel('Your text').inputValue(),'Mine');
    await dialog.getByRole('button',{name:'Save reviewed text'}).click();await until(async()=>await text()==='Mine','reviewed text');
  });
  await run('note removed elsewhere',async({op,open,type,url,context})=>{
    await op('createDecoration',{decoration:{id:'stay',type:'region',shape:'rectangle',text:'Stay',color:'palette:gold',x:400,y:40,width:200,height:160}});
    const page=await open();await type(page,'Homeless');await page.close();await op('removeDecoration',{decorationId:'note'});
    const next=await context.newPage();await next.goto(url);await next.locator('[data-decoration="stay"]').waitFor();await next.locator('#board-info-toggle').click();
    await next.getByRole('button',{name:'Recover unsaved text'}).click();assert.equal(await next.getByRole('textbox',{name:'Your text'}).inputValue(),'Homeless');
  });
  await run('two tabs',async({op,open,type,text})=>{
    await op('createDecoration',{decoration:{id:'other',type:'region',shape:'rectangle',text:'Other',color:'palette:gold',x:400,y:40,width:200,height:160}});
    const a=await open();await type(a,'From A');
    const b=await open();await b.waitForTimeout(2000);assert.equal(await text(),'Before','B leaves the words of a living tab alone');
    await type(b,'From B','other');await a.close();
    await b.reload();await until(async()=>await text()==='From A'&&await text('other')==='From B','both tabs\' words');
  });
  // Two tabs with words for the same place, both closed. The newest comes first; the other waits its turn.
  const kept=page=>page.evaluate(()=>Object.entries(localStorage).filter(([key])=>key.includes('/typed/')).map(([,value])=>value).join('\n'));
  await run('two closed tabs, one sticky',async({open,type,text})=>{
    const a=await open();await type(a,'From A');const b=await open();await type(b,'From B');await a.close();await b.close();
    const page=await open();await until(async()=>await text()==='From B','the newest is back');await page.waitForTimeout(2000);
    assert.equal(await text(),'From B','the older one overwrites nothing');assert.match(await kept(page),/From A/);
    await page.reload();await page.getByRole('button',{name:/^Retry/}).first().waitFor();assert.equal(await text(),'From B');assert.match(await kept(page),/From A/);
  });
  await run('two closed tabs, Quick jot',async({id,open})=>{
    const field=page=>page.getByRole('textbox',{name:'Quick jot'}),added=async words=>(await getBoardSnapshot(config,id)).decorations.filter(d=>d.text===words).length;
    const jot=async words=>{const page=await open();await page.keyboard.press('n');await field(page).waitFor();await page.keyboard.type(words);await page.waitForTimeout(400);return page;};
    const a=await jot('Jot A'),b=await jot('Jot B');await a.close();await b.close();
    const page=await open();await until(async()=>await field(page).count()&&await field(page).inputValue()==='Jot B','the newest is back');
    await page.waitForTimeout(1800);assert.equal(await field(page).inputValue(),'Jot B');assert.match(await kept(page),/Jot A/);
    await field(page).click();await page.keyboard.press('Enter');await until(async()=>await added('Jot B')===1,'the first is added');
    await until(async()=>!/Jot B/.test(await kept(page)),'saved words go');await page.keyboard.press('Escape');await field(page).waitFor({state:'detached'});
    await page.keyboard.press('n');assert.equal(await field(page).inputValue(),'Jot A','then the other');
    await page.keyboard.press('Enter');await until(async()=>await added('Jot A')===1,'both are added');await until(async()=>!/Jot/.test(await kept(page)),'nothing left behind');
  });
  await run('two closed tabs, Add > Item',async({open})=>{
    const form=async page=>{await page.locator('#workspace-add').click();await page.getByRole('menuitem',{name:/^Item/}).click();const dialog=page.getByRole('dialog',{name:'Add an idea'});await dialog.waitFor();return dialog;};
    const tabs=[];for(const words of ['Title A','Title B']){const page=await open(),dialog=await form(page);await dialog.getByLabel('Title').fill(words);await page.waitForTimeout(400);await page.keyboard.press('Escape');await dialog.waitFor({state:'detached'});tabs.push(page);}
    for(const tab of tabs)await tab.close();
    const page=await open();await page.waitForTimeout(1800);let dialog=await form(page);await until(async()=>await dialog.getByLabel('Title').inputValue()==='Title B','the newest');
    await page.waitForTimeout(300);assert.equal(await dialog.locator('.workspace-kept').count(),1,'one notice');assert.match(await kept(page),/Title A/);
    await dialog.getByRole('button',{name:'Start over'}).click();await page.keyboard.press('Escape');await dialog.waitFor({state:'detached'});
    dialog=await form(page);await until(async()=>await dialog.getByLabel('Title').inputValue()==='Title A','then the other');
  });
  await run('two closed tabs, one comment',async({open})=>{
    const box=page=>page.locator('.ct-card [contenteditable]').first(),start=async page=>{await page.keyboard.press('c');await page.locator('[data-decoration="note"]').click();await box(page).waitFor();};
    const tabs=[];for(const words of ['Remark A','Remark B']){const page=await open();await start(page);await page.keyboard.type(words);await page.waitForTimeout(400);tabs.push(page);}
    for(const tab of tabs)await tab.close();
    const page=await open();await page.waitForTimeout(1800);await start(page);await until(async()=>/Remark B/.test(await box(page).innerText()),'the newest');assert.match(await kept(page),/Remark A/);
    await page.keyboard.press('ControlOrMeta+Enter');await until(async()=>!/Remark B/.test(await kept(page)),'saved');assert.match(await kept(page),/Remark A/);
    await page.close();const next=await open();await next.waitForTimeout(1800);assert.match(await kept(next),/Remark A/,'still kept');
  });
  await run('nothing comes into a tab at work',async({open,type,text})=>{
    const a=await open();await a.keyboard.press('n');await a.getByRole('textbox',{name:'Quick jot'}).waitFor();await a.keyboard.type('A jot');await a.waitForTimeout(400);
    const s=await open();await type(s,'From S');
    const page=await open();await page.waitForTimeout(1800);await page.keyboard.press('c');await page.locator('[data-decoration="note"]').click();const box=page.locator('.ct-card [contenteditable]').first();await box.waitFor();
    await page.keyboard.type('One ');await a.close();await s.close();for(const letter of 'two three four five six seven eight'){await page.keyboard.type(letter);await page.waitForTimeout(70);}
    await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await page.waitForTimeout(400);
    assert.equal((await box.innerText()).trim(),'One two three four five six seven eight');assert.equal(await page.getByRole('textbox',{name:'Quick jot'}).count(),0);assert.equal(await text(),'Before');
    assert.match(await kept(page),/A jot/);assert.match(await kept(page),/From S/);
  });
  await run('clicking while the board loads',async({url,context,open,type,text})=>{
    const a=await open();await type(a,'Early click');await a.close();const page=await context.newPage();await page.goto(url,{waitUntil:'commit'});
    for(let i=0;i<12;i++){await page.mouse.click(1000,700);await page.waitForTimeout(40);}await until(async()=>await text()==='Early click','words back');
  });
  await run('typing while words wait: a notice, then Bring back',async({op,url,context,open,type,text})=>{
    await op('createDecoration',{decoration:{id:'other',type:'region',shape:'rectangle',text:'Other',color:'palette:gold',x:400,y:40,width:200,height:160}});
    const a=await open();await type(a,'Waiting');const item=(await op('createItem',{item:{title:'Text',content:{kind:'text',text:'hello'}},placement:{x:700,y:40,width:300,height:240}})).result.placementIds[0];await a.close();
    const page=await context.newPage();await page.goto(`${url}#items/${item}`);await page.locator('#reader-dialog').waitFor();await page.waitForTimeout(2200);assert.equal(await text(),'Before','nothing behind an open Tinka');
    await page.keyboard.press('Escape');await toast(page).getByRole('button',{name:'Bring back'}).click();await until(async()=>await text()==='Waiting','brought back');
  });
  await run('a box opened in a tab at work has the words',async({id,open,type,text})=>{
    const box=page=>page.locator('.ct-card [contenteditable]').first(),start=async page=>{await page.keyboard.press('c');await page.locator('[data-decoration="note"]').click();await box(page).waitFor();};
    const page=await open();await page.waitForTimeout(1800);await page.mouse.click(1000,700);
    const a=await open();await type(a,'From a closed tab');await a.keyboard.press('Escape').catch(()=>{});await until(async()=>await text()==='From a closed tab','Escape saves a sticky');
    const b=await open();await type(b,'Not saved');await b.close();const c=await open();await start(c);await c.keyboard.type('A remark');await c.waitForTimeout(400);await c.close();
    await page.waitForTimeout(700);const area=page.locator('.whiteboard-editor textarea');await page.locator('[data-decoration="note"]').dblclick();await area.waitFor();const shown=await area.inputValue();
    await page.keyboard.press('End');await page.keyboard.type(' yet');await page.keyboard.press('Escape');await until(async()=>/yet$/.test(await text()),'saved');
    if(shown==='Not saved')assert.equal(await text(),'Not saved yet');else assert.fail(`the editor showed ${shown}`);
    await start(page);assert.match(await box(page).innerText(),/A remark/);
  });
  await run('Cancel throws away words that came back in the editor',async({open,type,text})=>{
    const page=await open();await page.waitForTimeout(1800);const a=await open();await type(a,'Not wanted');await a.close();
    await page.locator('[data-decoration="note"]').dblclick();const area=page.locator('.whiteboard-editor textarea');await area.waitFor();assert.equal(await area.inputValue(),'Not wanted');
    await page.getByRole('button',{name:/^Cancel/}).first().click();await area.waitFor({state:'detached'});assert.doesNotMatch(await kept(page),/Not wanted/);
    await page.reload();await page.waitForTimeout(2200);assert.equal(await text(),'Before');
  });
  await run('a document opened in a tab at work has the words',async({id,open,context})=>{
    const a=await open();await a.mouse.move(700,500);await a.keyboard.press('d');await a.locator('.workspace-card.doc-editing').waitFor();await a.waitForTimeout(500);await a.keyboard.type('Saved');await a.waitForTimeout(1800);
    const page=await open();await page.waitForTimeout(1800);await page.mouse.click(1000,700);
    await a.route('**/api/documents/*',r=>r.abort());await a.keyboard.type(' and more');await a.waitForTimeout(500);await a.close();
    const card=page.locator('.workspace-card').first(),frame=card.locator('iframe');const area=await frame.boundingBox();await page.mouse.dblclick(area.x+area.width/2,area.y+area.height/2);await page.locator('.workspace-card.doc-editing').waitFor();
    await until(async()=>/and more/.test(await frame.contentFrame().locator('article').innerText()),'words in the editor');
  });
  await run('browser storage full',async({open,type})=>{
    const page=await open();await page.waitForTimeout(800);await page.evaluate(()=>{let s='x'.repeat(1<<20),i=0;while(s.length){try{localStorage.setItem('fill'+i++,s);}catch{s=s.slice(0,s.length>>1);}}});
    await type(page,'Words without room');await toast(page).getByText(/no room left/).waitFor();
  });
  await run('browser storage full, in a document',async({open})=>{
    const page=await open();await page.mouse.move(700,500);await page.keyboard.press('d');await page.locator('.workspace-card.doc-editing').waitFor();await page.waitForTimeout(500);
    await page.evaluate(()=>{let s='x'.repeat(1<<20),i=0;while(s.length){try{localStorage.setItem('fill'+i++,s);}catch{s=s.slice(0,s.length>>1);}}});
    await page.keyboard.type('Words without room');await toast(page).getByText(/no room left/).waitFor();
  });
  await run('on Home a notice is at the bottom, and pressing one over a form leaves the form',async({url,context})=>{
    const page=await context.newPage(),place=()=>page.evaluate(()=>{const r=document.querySelector('#workspace-toast').getBoundingClientRect();return {bottom:Math.round(innerHeight-r.bottom),off:Math.round(r.x+r.width/2-innerWidth/2)};});
    const form=()=>page.evaluate(async()=>{const m=await import('/app/workspace.js');m.makeDialog('A form','<input name="a">',()=>{});m.toast('Ready.',{action:'Press',run(){}});});
    for(const at of [new URL('/',url).href,url]){
      await page.goto(at);await page.waitForTimeout(500);await form();assert.deepEqual(await place(),{bottom:25,off:0});
      const box=await toast(page).getByRole('button').boundingBox(),dialog=page.locator('dialog.workspace-dialog[open]');
      await page.mouse.click(box.x+5,box.y+5);await page.waitForTimeout(200);assert.equal(await dialog.count(),1,'the form stays');
      await page.mouse.click(5,5);await dialog.waitFor({state:'hidden'});await toast(page).getByRole('button',{name:'Press'}).click();assert.equal(await toast(page).isVisible(),false);
    }
  });
  await run('a notice is in front of an opened document, and its button works',async({id,open})=>{
    const page=await open();await page.mouse.move(700,500);await page.keyboard.press('d');await page.locator('.workspace-card.doc-editing').waitFor();await page.waitForTimeout(500);await page.keyboard.type('Text');await page.waitForTimeout(1800);await page.keyboard.press('Escape');
    const placement=(await getBoardSnapshot(config,id)).placements[0].id;await page.goto(`${base}/boards/${id}/#items/${placement}`);await page.reload();await page.locator('#reader-dialog').waitFor();await page.waitForTimeout(1500);
    await page.frameLocator('#active-reader').frameLocator('.item-full-frame').getByRole('button',{name:/^Edit/}).first().click();await page.waitForTimeout(1200);
    await page.evaluate(()=>{let s='x'.repeat(1<<20),i=0;while(s.length){try{localStorage.setItem('fill'+i++,s);}catch{s=s.slice(0,s.length>>1);}}});
    await page.keyboard.type('Words without room');await toast(page).getByText(/no room left/).waitFor();
    const front=()=>page.evaluate(()=>{const r=document.querySelector('#workspace-toast').getBoundingClientRect(),e=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return !!e?.closest('#workspace-toast')&&r.bottom<=innerHeight&&Math.abs(r.x+r.width/2-innerWidth/2)<2;});
    assert.equal(await front(),true,'in front of the document');if(process.env.TINKA_EVIDENCE_DIR)await page.screenshot({path:path.join(process.env.TINKA_EVIDENCE_DIR,'notice-in-reader.png')});
    await page.evaluate(async()=>{(await import('/app/workspace.js')).toast('Ready.',{action:'Press',run:()=>{window.pressed=true;}});});await toast(page).getByRole('button',{name:'Press'}).click();assert.equal(await page.evaluate(()=>window.pressed),true);
    await page.evaluate(async()=>{(await import('/app/workspace.js')).toast('Still here');});await page.locator('#close-reader').click();await page.locator('#reader-dialog').waitFor({state:'hidden'});assert.equal(await toast(page).isVisible(),true,'also after closing');assert.equal(await front(),true);
  });
  await run('document, reload before it saved',async({id,open,context})=>{
    const page=await open();await page.mouse.move(700,500);await page.keyboard.press('d');await page.locator('.workspace-card.doc-editing').waitFor();
    await page.waitForTimeout(500);await page.keyboard.type('Words in a document');await page.waitForTimeout(400);await page.reload();
    await toast(page).getByText(/are back/).waitFor();
    const item=Object.values((await getBoardSnapshot(config,id)).items).find(i=>i.content?.kind==='markdown');
    const read=async()=>(await (await context.request.get(`${base}/resources/${item.content.resource.rootId}/${item.content.resource.path}`)).text());
    assert.match(await read(),/Words in a document/);await toast(page).getByRole('button',{name:'Undo'}).click();await until(async()=>!/Words in/.test(await read()),'document undo');
  });
  await run('document changed elsewhere',async({id,open,context})=>{
    const page=await open();await page.mouse.move(700,500);await page.keyboard.press('d');await page.locator('.workspace-card.doc-editing').waitFor();
    await page.waitForTimeout(500);await page.route('**/api/documents/*',r=>r.abort());await page.keyboard.type('My lines');await page.waitForTimeout(500);await page.close();
    const item=Object.values((await getBoardSnapshot(config,id)).items).find(i=>i.content?.kind==='markdown');
    const file=(await readdir(fixture,{recursive:true})).find(f=>f.endsWith(`/${item.content.resource.path}`)&&!f.includes('.state'));assert.ok(file);
    await writeFile(path.join(fixture,file),'# Theirs\n');
    const next=await open();const dialog=next.getByRole('dialog',{name:'Two versions of a document'});await toast(next).getByRole('button',{name:'See both'}).click();await dialog.waitFor();
    assert.match(await dialog.getByLabel('Saved now').inputValue(),/Theirs/);assert.match(await dialog.getByLabel('Yours').inputValue(),/My lines/);
  });
  await run('Quick jot',async({id,open})=>{
    const page=await open();await page.keyboard.press('n');const field=page.getByRole('textbox',{name:'Quick jot'});await field.waitFor();
    await page.keyboard.type('Half a jot');await page.waitForTimeout(400);await page.reload();await until(async()=>await field.count()&&await field.inputValue()==='Half a jot','jot back');
    assert.equal(await field.evaluate(e=>e===document.activeElement),false,'back without taking the keyboard');
    await field.click();await page.keyboard.press('Escape');await field.waitFor({state:'detached'});await page.reload();await page.locator('[data-decoration="note"]').waitFor();await page.waitForTimeout(1800);
    assert.equal(await field.count(),0,'closed stays closed');await page.keyboard.press('n');await until(async()=>await field.count()&&await field.inputValue()==='Half a jot','Escape kept it');
    await page.keyboard.press('Enter');await until(async()=>(await getBoardSnapshot(config,id)).decorations.some(d=>d.text==='Half a jot'),'jot added');
    let held;await page.route('**/api/operations',r=>{held=r;});await page.keyboard.type('On its way');await page.keyboard.press('Enter');await until(()=>!!held,'sent');
    await page.unrouteAll({behavior:'ignoreErrors'});await page.reload();await until(async()=>(await getBoardSnapshot(config,id)).decorations.filter(d=>d.text==='On its way').length===1,'unsent jot added once');
  });
  await run('Add > Item',async({id,open})=>{
    const page=await open();const openForm=async()=>{await page.locator('#workspace-add').click();await page.getByRole('menuitem',{name:/^Item/}).click();};
    await openForm();const dialog=page.getByRole('dialog',{name:'Add an idea'});await dialog.getByLabel('Title').fill('A title');await dialog.getByLabel('Description').fill('A description');
    await page.waitForTimeout(400);await page.reload();await toast(page).getByRole('button',{name:'Open'}).click();
    await until(async()=>await dialog.getByLabel('Description').inputValue()==='A description','description back');assert.equal(await dialog.getByLabel('Title').inputValue(),'A title');
    await page.keyboard.press('Escape');await dialog.waitFor({state:'detached'});await openForm();await until(async()=>await dialog.getByLabel('Title').inputValue()==='A title','Escape kept it');
    await dialog.getByRole('button',{name:'Start over'}).click();assert.equal(await dialog.getByLabel('Title').inputValue(),'');
    await dialog.getByLabel('Title').fill('Second');await dialog.getByRole('button',{name:'Add idea'}).click();await dialog.waitFor({state:'detached'});
    await openForm();await page.waitForTimeout(300);assert.equal(await dialog.getByLabel('Title').inputValue(),'','saved words do not return');
  });
  await run('comment in a closed tab',async({open})=>{
    const page=await open();const start=async p=>{await p.keyboard.press('c');await p.locator('[data-decoration="note"]').click();await p.locator('.ct-card [contenteditable]').waitFor();};
    await start(page);await page.keyboard.type('A remark');await page.waitForTimeout(400);await page.close();
    const next=await open();await next.waitForTimeout(1800);await start(next);await until(async()=>/A remark/.test(await next.locator('.ct-card [contenteditable]').first().innerText()),'comment back');
  });
  await run('killed browser',async({url,text})=>{
    const profile=path.join(fixture,'profile');
    for(const wait of [6000,1000]){
      const own=await chromium.launchPersistentContext(profile,{...launch,...options}),page=own.pages()[0]||await own.newPage();
      await page.goto(url);await page.locator('[data-decoration="note"]').dblclick();await page.locator('.whiteboard-editor textarea').waitFor();
      await page.keyboard.press('ControlOrMeta+a');await page.keyboard.type(`Killed after ${wait}`);await page.waitForTimeout(wait);
      const pids=execFileSync('pgrep',['-f',profile]).toString().trim().split('\n');for(const pid of pids)try{process.kill(Number(pid),'SIGKILL');}catch{}
      await own.close().catch(()=>{});await new Promise(r=>setTimeout(r,500));
      const again=await chromium.launchPersistentContext(profile,{...launch,...options}),after=again.pages()[0]||await again.newPage();
      await after.goto(url);await after.locator('[data-decoration="note"]').waitFor();
      let back=true;try{await until(async()=>await text()===`Killed after ${wait}`,'x',40);}catch{back=false;}
      console.log(`     killed ${wait} ms after the last letter: ${back?'back':'gone'}`);await again.close();
      if(wait===6000)assert.ok(back,'words typed six seconds before the crash are back');
    }
  });
  assert.deepEqual(errors,[]);
  console.log(`Typed words: ${passed} passed, ${failed} failed.`);if(failed)process.exitCode=1;
} finally {await browser?.close();if(server)await closeAppServer(server);await rm(fixture,{recursive:true,force:true});}
