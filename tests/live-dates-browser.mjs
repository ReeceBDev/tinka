// A file saved while the board is open brings new dates without redrawing the board: open menus stay
// open, the board is read once, and a Grid sorted by Last changed waits for the menu. Headless, temporary project.
import './helpers/offline.mjs';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,rm,writeFile,utimes,rename} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {mock} from 'node:test';
import {pathToFileURL} from 'node:url';
import {main} from '../cli.mjs';
import {loadConfig} from '../lib/config.mjs';
import {listen,closeAppServer} from '../server.mjs';
import {applyOperation} from '../lib/workspace.mjs';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE?pathToFileURL(process.env.PLAYWRIGHT_MODULE).href:'playwright');
const root=await mkdtemp(path.join(os.tmpdir(),'tinka-live-dates-'));let browser,server;const errors=[];
try{
  const configPath=path.join(root,'config.json');await main(['init','--config',configPath,'--boards',path.join(root,'boards'),'--label','Live dates']);const config=await loadConfig(configPath);
  const op=async(type,data)=>(await applyOperation(config,{type,...data})).result,assets=path.join(config.boardsRoot,'assets');await mkdir(assets);
  // The board was made over the last weeks, one Tinka a day.
  const day=864e5,start=Date.now()-20*day,names=['Delta','Alpha','Charlie','Bravo','Echo','Golf'],made=[];mock.timers.enable({apis:['Date'],now:start});
  await op('updateWorkspace',{patch:{resourceRoots:{assets:{path:'../assets'}}}});await op('createBoard',{id:'live',title:'Live'});
  for(const [i,name] of names.entries()){mock.timers.setTime(start+i*day);const file=path.join(assets,`${name}.html`);await writeFile(file,`<h1>${name}</h1>`);await utimes(file,new Date(start+i*day),new Date(start+i*day));
    made.push(await op('createItem',{boardId:'live',item:{title:name,content:{kind:'html',resource:{rootId:'assets',path:`${name}.html`}}},placement:{x:40+(i%3)*380,y:60+Math.floor(i/3)*320,width:320,height:220}}));}
  mock.timers.reset();
  server=await listen(config,{port:0});const base=`http://127.0.0.1:${server.address().port}`;browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_EXECUTABLE?{executablePath:process.env.CHROMIUM_EXECUTABLE}:{})});
  const page=await(await browser.newContext({viewport:{width:1440,height:960}})).newPage();page.on('pageerror',error=>errors.push(error.message));
  let reads=0;const writes=[];page.on('request',request=>{if(request.method()!=='GET')writes.push(request.url());else if(/\/api\/boards\/live(\?|$)/.test(request.url()))reads++;});
  const card=name=>page.locator('.workspace-card').filter({hasText:name}).first(),tag=name=>card(name).locator('[data-age]').textContent();
  // Tinka distrusts file times from the minute its own records were copied in, as these just were, so each save is dated a little earlier.
  let minute=-300;const save=async(name,text)=>{const draft=path.join(root,'draft.html'),when=new Date(Date.now()+(minute+=15)*6e4);await writeFile(draft,`<h1>${name}</h1><p>${text}</p>`);await utimes(draft,when,when);await rename(draft,path.join(assets,`${name}.html`));};
  const newest=(name,timeout=6000)=>page.waitForFunction(n=>[...document.querySelectorAll('.workspace-card')].some(c=>c.textContent.includes(n)&&/^Newest/.test(c.querySelector('[data-age]')?.textContent||'')),name,{timeout});
  await page.goto(`${base}/boards/live/`);await page.locator('.workspace-card').nth(5).waitFor();await page.waitForTimeout(1500);assert.match(await tag('Golf'),/^Newest/);

  // An open "More" menu survives files saved by an agent, while tags and button names follow them.
  await card('Bravo').locator('[data-placement-select]').evaluate(el=>el.click());await page.locator('#workspace-selection [data-selection-more]').click();const menu=page.locator('.selection-actions-menu');await menu.waitFor();
  const before=await card('Alpha').locator('.workspace-panel-title,h3 [data-open]').first().getAttribute('aria-label');
  for(const [name,text] of [['Alpha','one'],['Charlie','two'],['Alpha','three']]){const from=reads;await save(name,text);await page.waitForTimeout(2500);assert.equal(await menu.isVisible(),true,`the menu stays open when ${name} is saved`);assert.equal(reads-from,1,'one read for one save');}
  assert.match(await tag('Alpha'),/^Newest/);const after=await card('Alpha').locator('.workspace-panel-title,h3 [data-open]').first().getAttribute('aria-label');assert.notEqual(after,before);assert.match(after,/^Alpha, newest, changed /);assert.doesNotMatch(await card('Golf').locator('.workspace-panel-title,h3 [data-open]').first().getAttribute('aria-label'),/newest/);
  await page.keyboard.press('Escape');await page.keyboard.press('Escape');

  // With the cursor in the panel's search field, the same save is still one read, and its date shows at once.
  await page.locator('#project-navigator-toggle').click();await page.locator('#navigator-query').waitFor();await page.locator('#navigator-query').focus();await page.waitForTimeout(500);
  reads=0;await save('Echo','four');await page.waitForTimeout(5000);assert.equal(reads,1,`the board is read once, not ${reads} times`);assert.match(await tag('Echo'),/^Newest/);await page.keyboard.press('Escape');await page.keyboard.press('Escape');

  // A saved board change brings its own dates: no second read for them.
  reads=0;await op('updateBoard',{boardId:'live',patch:{title:'Renamed'}});await page.waitForFunction(()=>document.querySelector('#board-title').textContent==='Renamed');await page.waitForTimeout(2000);assert.equal(reads,1,'a board change is read once');

  // Grid, Last changed: the order follows a save, but not under an open menu.
  await page.locator('#board-info-toggle').click();await page.locator('[data-mode=grid]').click();await page.keyboard.press('Escape');await page.locator('[data-grid-sort=changed]').click();
  const order=()=>page.locator('.workspace-card').evaluateAll((cards,names)=>cards.map(c=>names.find(n=>c.textContent.includes(n))),names),first=await order();assert.equal(first[0],'Echo');
  await save('Delta','five');await page.waitForFunction(()=>document.querySelector('.workspace-card').textContent.includes('Delta'),{},{timeout:6000});
  await card('Golf').hover();await card('Golf').locator('.workspace-tile-more').click();const tile=page.locator('.workspace-tile-menu');await tile.waitFor();
  reads=0;await save('Bravo','six');await newest('Bravo');await page.waitForTimeout(1500);assert.equal(await tile.isVisible(),true,'the card menu stays open');assert.equal((await order())[0],'Delta','nothing moves under an open menu');
  await page.keyboard.press('Escape');await tile.waitFor({state:'hidden'});await page.waitForFunction(()=>document.querySelector('.workspace-card').textContent.includes('Bravo'),{},{timeout:3000});assert.equal(reads,1,'the waiting order needs no second read');
  assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);console.log(JSON.stringify({passed:true}));
}finally{await browser?.close();if(server)await closeAppServer(server);await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});}
