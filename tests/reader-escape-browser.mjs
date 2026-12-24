// Escape pressed on Tinka's own bar is the opened page's first, and Tinka's when the page does nothing with it.
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,rm,writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {main} from '../cli.mjs';
import {loadConfig} from '../lib/config.mjs';
import {applyOperation} from '../lib/workspace.mjs';
import {createAppServer,closeAppServer} from '../server.mjs';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE?pathToFileURL(process.env.PLAYWRIGHT_MODULE).href:'playwright');
const fixture=await mkdtemp(path.join(os.tmpdir(),'tinka-escape-'));let server,browser,failed=0;
try {
  const boards=path.join(fixture,'boards'),assets=path.join(boards,'assets'),file=path.join(fixture,'local/config.json');await mkdir(assets,{recursive:true});
  await writeFile(path.join(assets,'peek.html'),`<!doctype html><button id="open" onclick="peek.hidden=false">Topic</button><div id="peek" hidden>Peek</div><script>addEventListener('keydown',e=>{if(e.key==='Escape'&&!peek.hidden){peek.hidden=true;e.preventDefault();}})</script>`);
  await writeFile(path.join(assets,'framed.html'),(await readFile(path.join(assets,'peek.html'),'utf8')).replace('<script>','<iframe srcdoc="Inside"></iframe><script>'));
  await writeFile(path.join(assets,'slow.html'),(await readFile(path.join(assets,'peek.html'),'utf8')).replace('<script>','<img src="late.png" alt=""><script>'));
  await writeFile(path.join(assets,'native.html'),'<!doctype html><button id="open" onclick="box.showModal()">Dialog</button><button id="pop" popovertarget="tip">Popover</button><dialog id="box">Box <button>In it</button></dialog><div id="tip" popover>Tip</div>');
  await writeFile(path.join(assets,'parts.html'),`<!doctype html><button id="open">Page</button><x-outer></x-outer><script>
    customElements.define('x-inner',class extends HTMLElement{connectedCallback(){this.attachShadow({mode:'open'}).innerHTML='<dialog>In a component <button>In it</button></dialog><div popover>Tip</div>';}});
    customElements.define('x-outer',class extends HTMLElement{connectedCallback(){this.attachShadow({mode:'open'}).innerHTML='<x-inner></x-inner>';}});</script>`);
  // Letters typed into it are kept; / opens a peek, which Escape closes.
  await writeFile(path.join(assets,'typing.html'),`<!doctype html><button id="open">Page</button><div id="peek" hidden>Peek</div><img src="late.png" alt=""><script>window.typed='';addEventListener('keydown',e=>{if(e.key==='/')peek.hidden=false;else if(e.key==='Escape'&&!peek.hidden){peek.hidden=true;e.preventDefault();}else if(e.key.length===1)typed+=e.key;})</script>`);
  for(const name of ['selfish','selfish2'])await writeFile(path.join(assets,`${name}.html`),'<!doctype html><button id="open">Page</button><input id="t"><script>t.focus()</script>');
  await writeFile(path.join(assets,'keeps.html'),'<!doctype html><button id="open">Keeps</button><script>addEventListener("keydown",e=>{if(e.key==="Escape")e.preventDefault();})</script>');
  await writeFile(path.join(assets,'plain.html'),'<!doctype html><button id="open">Nothing</button>');
  await main(['init','--config',file,'--boards',boards,'--label','Escape']);const config=await loadConfig(file);
  const op=(type,fields)=>applyOperation(config,{type,...fields});
  await op('updateWorkspace',{patch:{resourceRoots:{assets:{path:'../assets'}}}});
  await op('createBoard',{id:'esc',title:'Escape'});const ids={};let x=0;
  for(const name of ['peek','plain','framed','slow','native','parts','typing','keeps'])ids[name]=(await op('createItem',{boardId:'esc',item:{title:name,content:{kind:'html',resource:{rootId:'assets',path:`${name}.html`}}},placement:{x:(x+=500),y:0,width:400,height:300}})).result.placementIds[0];
  const boardOf={};
  for(const [board,names] of [['alone',['selfish']],['among',['selfish','plain','selfish2','typing']]]){
    await op('createBoard',{id:board,title:board});let at=0;
    for(const name of names){const id=(await op('createItem',{boardId:board,item:{title:name,content:{kind:'html',resource:{rootId:'assets',path:`${name}.html`}}},placement:{x:(at++%2)*320,y:at>2?240:0,width:300,height:220}})).result.placementIds[0];ids[board]??=id;}
    boardOf[board]=board;
  }
  server=createAppServer(config);await new Promise(r=>server.listen(0,'127.0.0.1',r));const base=`http://127.0.0.1:${server.address().port}`;
  browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_EXECUTABLE?{executablePath:process.env.CHROMIUM_EXECUTABLE}:{})});
  const run=async(name,which,test)=>{
    const page=await browser.newPage({viewport:{width:1280,height:900}});
    try{
      await page.route('**/late.png*',async route=>{await new Promise(r=>setTimeout(r,2500));await route.abort().catch(()=>{});});
      await page.goto(`${base}/boards/${boardOf[which]||'esc'}/#items/${ids[which]}`,{waitUntil:'commit'});const dialog=page.locator('#reader-dialog');await dialog.waitFor();
      let inner;
      for(let i=0;i<80&&!inner;i++){
        let frame=await (await page.$('#active-reader')).contentFrame();
        for(const f of frame?[frame,...frame.childFrames()]:[])if(await f.locator('#open').isVisible().catch(()=>false))inner=f;
        if(!inner)await page.waitForTimeout(80);
      }
      assert.ok(inner,'page open in the reader');if(which==='slow')await inner.locator('#open').dblclick({noWaitAfter:true});else{await page.waitForTimeout(500);await inner.locator('#open').click();}
      await test({page,inner,dialog,peek:inner.locator('#peek'),esc:async()=>{await page.keyboard.press('Escape');await page.waitForTimeout(150);}});console.log(`ok   ${name}`);
    }catch(e){failed++;console.log(`FAIL ${name}: ${e.message.split('\n').slice(0,3).join(' | ')}`);}
    await page.close();
  };
  const zoomIn=p=>p.locator('#reader-dialog').getByRole('button',{name:/zoom in/i}).first().click();
  await run('zoom click, then Escape is the page\'s','peek',async({page,dialog,peek,esc})=>{
    await zoomIn(page);await zoomIn(page);await page.waitForTimeout(100);await esc();assert.equal(await peek.isVisible(),false,'peek closed');assert.equal(await dialog.isVisible(),true,'reader still open');
    await esc();assert.equal(await dialog.isVisible(),false,'then the reader closes');
  });
  await run('the page was never touched after its peek opened by itself','peek',async({page,inner,dialog,peek,esc})=>{
    await page.locator('#reader-stage').focus();await inner.evaluate(()=>{document.querySelector('#peek').hidden=false;});await esc();assert.equal(await peek.isVisible(),false);assert.equal(await dialog.isVisible(),true);await esc();assert.equal(await dialog.isVisible(),false);
  });
  await run('a page with a frame of its own is asked itself','framed',async({page,dialog,peek,esc})=>{
    await zoomIn(page);await esc();assert.equal(await peek.isVisible(),false);assert.equal(await dialog.isVisible(),true);await esc();assert.equal(await dialog.isVisible(),false);
  });
  await run('a double-click before the page finished loading, Escape after','slow',async({page,dialog,peek,esc})=>{
    assert.equal(await peek.isVisible(),true,'opened before the page finished loading');await page.waitForTimeout(3000);await esc();assert.equal(await peek.isVisible(),false,'peek closed');assert.equal(await dialog.isVisible(),true,'reader still open');
  });
  await run('a native dialog or popover closes first, with the keys in the page or on the bar','native',async({page,inner,dialog,esc})=>{
    const box=()=>inner.evaluate(()=>document.querySelector('#box').open),tip=()=>inner.evaluate(()=>document.querySelector('#tip').matches(':popover-open'));
    assert.equal(await box(),true);await esc();assert.equal(await box(),false,'dialog, keys in the page');assert.equal(await dialog.isVisible(),true);
    await inner.locator('#pop').click();assert.equal(await tip(),true);await esc();assert.equal(await tip(),false,'popover, keys in the page');assert.equal(await dialog.isVisible(),true);
    await inner.locator('#open').click();await zoomIn(page);await page.locator('#reader-stage').focus();await esc();assert.equal(await box(),false,'dialog, keys on the bar');assert.equal(await dialog.isVisible(),true);
    await inner.evaluate(()=>document.querySelector('#tip').showPopover());await page.locator('#reader-stage').focus();await esc();assert.equal(await tip(),false,'popover, keys on the bar');assert.equal(await dialog.isVisible(),true);
    await esc();assert.equal(await dialog.isVisible(),false,'then the reader');
  });
  await run('a dialog or popover inside web components closes first too','parts',async({page,inner,dialog,esc})=>{
    const part=(name,act)=>inner.evaluate(([name,act])=>{const root=document.querySelector('x-outer').shadowRoot.querySelector('x-inner').shadowRoot,element=root.querySelector(name);if(act)element[act]();return element.matches(':modal,:popover-open');},[name,act]);
    for(const [name,act] of [['dialog','showModal'],['[popover]','showPopover']])for(const where of ['page','bar']){
      assert.equal(await part(name,act),true);if(where==='bar')await page.locator('#reader-stage').focus();
      await esc();assert.equal(await part(name),false,`${name}, keys in the ${where}`);assert.equal(await dialog.isVisible(),true);await inner.locator('#open').click();
    }
    await esc();assert.equal(await dialog.isVisible(),false,'then the reader');
  });
  const again=async page=>{let inner;for(let i=0;i<80&&!inner;i++){for(const f of page.frames())if(/typing\.html/.test(f.url())&&await f.evaluate(()=>typeof typed==='string'&&!!parent.frameElement&&parent.frameElement.id==='active-reader').catch(()=>false))inner=f;if(!inner)await page.waitForTimeout(50);}assert.ok(inner,'page open again');return inner;};
  await run('after a reload the page has the keyboard again, if it had it before','typing',async({page,dialog,esc})=>{
    await page.reload({waitUntil:'commit'});let inner=await again(page);await page.waitForTimeout(250);await page.keyboard.type('on');assert.equal(await inner.evaluate(()=>typed),'on','letters while it still loads');
    await page.waitForTimeout(3000);await page.keyboard.type('ward/');assert.equal(await inner.evaluate(()=>typed),'onward');assert.equal(await inner.locator('#peek').isVisible(),true);
    await esc();assert.equal(await inner.locator('#peek').isVisible(),false,'Escape is the page\'s first');assert.equal(await dialog.isVisible(),true);
    await esc();assert.equal(await dialog.isVisible(),false,'then the reader closes');
  });
  await run('after a reload Tinka keeps the keyboard, if it had it or was clicked meanwhile','typing',async({page})=>{
    const focused=()=>page.evaluate(()=>document.activeElement.id);
    await page.locator('#reader-stage').focus();await page.reload({waitUntil:'commit'});await again(page);await page.waitForTimeout(3000);assert.equal(await focused(),'reader-stage','Tinka had it');
    await (await again(page)).locator('#open').click();await page.route('**/typing.html*',async route=>{await new Promise(r=>setTimeout(r,1500));await route.continue().catch(()=>{});});
    await page.reload({waitUntil:'commit'});await page.locator('#reader-zoom-toggle').click();await again(page);await page.waitForTimeout(500);assert.notEqual(await focused(),'active-reader','clicked meanwhile');
  });
  // Its preview on the board behind takes the keyboard for itself too, at the same time or last.
  const isReader=async f=>{try{for(let p=f;p;p=p.parentFrame())if(p.parentFrame()&&!p.parentFrame().parentFrame())return await(await p.frameElement()).getAttribute('id')==='active-reader';}catch{}return false;};
  const fieldsOf=async page=>{const found={reader:[],behind:[]};for(const f of page.frames())if(/selfish/.test(f.url()))found[await isReader(f)?'reader':'behind'].push(await f.evaluate(()=>document.getElementById('t').value));return found;};
  for(const which of ['alone','among'])for(const late of [false,true])await run(`a preview behind the reader never gets the keyboard: ${which}, ${late?'preview last':'both at once'}`,which,async({page,inner,dialog,esc})=>{
    if(late)await page.route('**/selfish*.html*',async route=>{if(!await isReader(route.request().frame()))await new Promise(r=>setTimeout(r,1500));await route.continue().catch(()=>{});});
    await inner.locator('#t').click();await page.keyboard.type('x');
    await page.reload({waitUntil:'commit'});await page.waitForTimeout(3500);
    assert.equal(await page.evaluate(()=>document.activeElement.id),'active-reader');
    await page.keyboard.type('abc');const {reader,behind}=await fieldsOf(page);assert.ok(behind.length,'a preview is there');assert.deepEqual(reader,['abc']);assert.ok(behind.every(v=>!v),'nothing in a preview');
    // Without a reload: a preview that comes back while the person types.
    await page.evaluate(()=>{for(const f of document.querySelectorAll('iframe'))if(f.id!=='active-reader')f.contentWindow.location.reload();});
    for(const letter of 'defgh'){await page.waitForTimeout(400);await page.keyboard.type(letter);}
    const after=await fieldsOf(page);assert.deepEqual(after.reader,['abcdefgh']);assert.ok(after.behind.every(v=>!v),'still nothing in a preview');
    await esc();assert.equal(await dialog.isVisible(),false,'Escape closes the reader');
  });
  await run('a page that keeps every Escape is left with Tinka\'s own button, at every width','keeps',async({page,dialog,esc})=>{
    for(let i=0;i<3;i++)await esc();assert.equal(await dialog.isVisible(),true);
    const up=page.locator('#close-reader');
    for(const width of [1440,768,390,320]){await page.setViewportSize({width,height:800});await page.waitForTimeout(250);const r=await up.boundingBox();
      assert.ok(r&&r.x>=0&&r.x+r.width<=width&&r.y>=0,`in sight at ${width}`);assert.ok(await up.evaluate(el=>{const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));}),`on top at ${width}`);}
    await up.click();await page.waitForTimeout(200);assert.equal(await dialog.isVisible(),false);
  });
  await run('words typed before the page finished loading stay in it','slow',async({page,inner})=>{
    await inner.evaluate(()=>document.body.append(Object.assign(document.createElement('textarea'),{id:'field'})));await inner.locator('#field').click({noWaitAfter:true});await page.waitForTimeout(300);await page.keyboard.type('early words');
    assert.equal(await inner.evaluate(()=>document.readyState),'interactive','still loading');assert.equal(await inner.locator('#field').inputValue(),'early words');
  });
  await run('a page that ignores Escape closes with one press','plain',async({page,dialog,esc})=>{await zoomIn(page);await esc();assert.equal(await dialog.isVisible(),false);});
  await run('a menu closes first, then the peek, then the reader','peek',async({page,dialog,peek,esc})=>{
    await page.locator('#reader-zoom-toggle').click();const menu=page.locator('#reader-zoom-menu');await menu.waitFor();await page.waitForTimeout(100);
    await esc();assert.equal(await menu.isVisible(),false);assert.equal(await peek.isVisible(),true);await esc();assert.equal(await peek.isVisible(),false);assert.equal(await dialog.isVisible(),true);await esc();assert.equal(await dialog.isVisible(),false);
  });
  await run('Notes keeps typing and closes with Escape','peek',async({page,dialog,peek,esc})=>{
    const note=page.locator('#reader-note');await page.locator('#notes-toggle').click();await note.waitFor();await note.click();await page.keyboard.type('Typed here');assert.match(await note.inputValue(),/Typed here/);
    await esc();assert.equal(await note.isVisible(),false);assert.equal(await dialog.isVisible(),true);await esc();assert.equal(await peek.isVisible(),false);assert.equal(await dialog.isVisible(),true);
  });
  await run('⌘Z after a click on the bar reaches the page; not with a menu open','peek',async({page,inner})=>{
    await inner.evaluate(()=>{window.undos=0;addEventListener('keydown',e=>{if(e.key==='z'&&(e.metaKey||e.ctrlKey))window.undos++;});});
    const undos=()=>inner.evaluate(()=>window.undos),press=async()=>{await page.waitForTimeout(80);await page.keyboard.press('ControlOrMeta+z');};
    await zoomIn(page);await press();assert.equal(await undos(),1,'after zoom');
    const bar=await page.locator('#reader-dialog header').first().boundingBox();await page.mouse.click(bar.x+bar.width/2,bar.y+bar.height/2);await press();assert.equal(await undos(),2,'after the empty bar');
    await page.locator('#reader-zoom-toggle').click();await press();assert.equal(await undos(),2,'a menu keeps the keyboard');
  });
  await run('after a click on the bar a field in the page has its caret back','peek',async({page,inner})=>{
    await inner.evaluate(()=>document.body.append(Object.assign(document.createElement('textarea'),{id:'field'})));await inner.locator('#field').click();await page.keyboard.type('one');
    await zoomIn(page);await page.waitForTimeout(150);await page.keyboard.type(' two');assert.equal(await inner.locator('#field').inputValue(),'one two');
  });
  await run('a click on the empty canvas keeps the keys with Tinka','peek',async({page})=>{
    const stage=await page.locator('#reader-stage').boundingBox(),content=await page.locator('#active-reader').boundingBox();
    const point=content.x-stage.x>20?{x:stage.x+8,y:stage.y+stage.height/2}:stage.x+stage.width-content.x-content.width>20?{x:stage.x+stage.width-8,y:stage.y+stage.height/2}:null;
    if(!point){await page.evaluate(()=>{const frame=document.querySelector('#active-reader');frame.style.marginLeft='120px';});}
    await page.mouse.click(point?.x??stage.x+20,point?.y??stage.y+stage.height/2);await page.waitForTimeout(150);
    assert.equal(await page.evaluate(()=>document.activeElement.id),'reader-stage');
  });
  await run('Tab users keep their place','peek',async({page})=>{
    await zoomIn(page);await page.evaluate(()=>document.querySelector('#reader-zoom-menu')?.previousElementSibling?.focus?.());
    await page.locator('#reader-dialog button:visible').first().focus();await page.keyboard.press('Tab');const before=await page.evaluate(()=>document.activeElement.outerHTML.slice(0,80));
    await page.waitForTimeout(150);assert.equal(await page.evaluate(()=>document.activeElement.outerHTML.slice(0,80)),before);assert.notEqual(await page.evaluate(()=>document.activeElement.id),'active-reader');
  });
  console.log(failed?`${failed} failed`:'Reader Escape passed.');if(failed)process.exitCode=1;
} finally {await browser?.close();if(server)await closeAppServer(server);await rm(fixture,{recursive:true,force:true});}
