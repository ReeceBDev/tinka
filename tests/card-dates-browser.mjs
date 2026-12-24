// Dates on cards: wording, the newest mark, room for the tag, and the Grid and Home sorts. Headless, on a temporary project.
import './helpers/offline.mjs';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {pathToFileURL} from 'node:url';
import {main} from '../cli.mjs';
import {loadConfig} from '../lib/config.mjs';
import {listen,closeAppServer} from '../server.mjs';
import {applyOperation} from '../lib/workspace.mjs';
import {ageLabels,ageTip,ageName,lastChanged,layoutAges,newestGroup,planAges} from '../public/age-tags.js';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE?pathToFileURL(process.env.PLAYWRIGHT_MODULE).href:'playwright');

// The rules on their own, at a fixed time.
const now=new Date(2026,11,21,15,0),at=(month,day,hour,minute=0)=>new Date(2026,month-1,day,hour,minute).toISOString(),dated=list=>list.map((time,index)=>({id:String(index),changed:{at:time,basis:'recorded'}}));
{
  assert.deepEqual(ageLabels([at(12,21,14,30),at(12,21,9),at(12,20,15,40),at(12,17,9,5),at(11,6,8)],now).map(w=>w.full),['30 min ago','6 hours ago','Yesterday, 3:40 PM','Thu, 9:05 AM','Nov 6']);
  const twins=ageLabels([at(11,17,6,27),at(11,17,9,2),at(11,6,8)],now);
  assert.deepEqual(twins.map(w=>w.full),['Nov 17, 6:27 AM','Nov 17, 9:02 AM','Nov 6'],'neighbours on one day also get the time');assert.deepEqual(twins.map(w=>w.day),['Nov 17','Nov 17','Nov 6'],'short of room, the time goes and the day stays');
  assert.equal(ageLabels([at(12,17,9,5)],now)[0].day,'Thu');
  // Ten minutes, then the same minute, then nothing.
  const group=list=>[...newestGroup(list.map((time,index)=>({id:index,at:time})))];
  const old=[at(10,1,9),at(10,2,9),at(10,3,9),at(10,4,9),at(10,5,9)];
  assert.deepEqual(group([at(11,17,9,8),at(11,17,9),...old]),[0,1]);assert.deepEqual(group([at(11,17,9,8),at(11,17,9,8),at(11,17,9),...old.slice(0,2)]),[0,1],'over a third narrows to the minute');
  assert.deepEqual(group([at(11,17,9),at(11,17,9),at(11,17,9),old[0]]),[],'over half marks nothing');
  const same=planAges(dated([at(10,20,7,4),at(10,20,7,4)]),now);assert.equal(same.uniform,true);assert.equal(same.summary,'All changed Oct 20, 7:04 AM');assert.equal(planAges([{id:'a',changed:{at:at(10,20,7,4),basis:'atMost'}}],now).summary,'Changed by Oct 20, 7:04 AM');
  assert.match(ageTip({at:at(11,17,9),basis:'atMost',via:{title:'Reader fit'}},at(11,1,9)),/^No later than .*\nNewest inside: Reader fit\nCreated /);assert.equal(ageName({at:at(11,17,9),basis:'atMost'},true),', newest, changed no later than November 17, 2026 at 9:00 AM');
  // Room: full, then the day, then nothing; the newest keeps a mark, and no tag touches another card.
  const tags=planAges(dated([at(11,17,9),at(11,6,8),at(11,5,8)]),now).tags,cards=width=>[0,1,2].map(i=>({id:String(i),x:i*(width+20),y:100,width,height:200}));
  assert.deepEqual([...layoutAges(cards(400),tags,{zoom:1}).tags.values()].map(t=>t.text),['Newest · Nov 17','Nov 6','Nov 5']);
  const small=layoutAges(cards(400),tags,{zoom:.1}).tags;assert.equal(small.get('0').form,'dot');assert.equal(small.get('1').form,'none');
  // When the newest can only show a mark, an older date beside it would pass for the board's newest.
  const crowded=cards(400).concat({id:'x',x:0,y:0,width:400,height:98}),alone=layoutAges(crowded,tags,{zoom:1});assert.deepEqual([...alone.tags.values()].map(t=>t.form),['dot','none','none']);assert.equal(alone.dated,false);
  const plain=planAges(dated([at(11,17,9),at(11,17,9),at(11,17,9),at(10,1,9)]),now).tags,four=[0,1,2].map(i=>({id:String(i),x:i*30,y:100,width:20,height:200})).concat({id:'3',x:900,y:100,width:400,height:200});assert.equal(layoutAges(four,plain,{zoom:1}).dated,false,'the same holds when nothing is marked');
  assert.equal(lastChanged({at:at(11,17,9),basis:'recorded'},now),'Last changed Nov 17');assert.equal(lastChanged({at:at(12,21,14,30),basis:'atMost'},now),'Last changed by today');
  const above=cards(400).concat({id:'x',x:0,y:0,width:400,height:98});assert.equal(layoutAges(above,tags,{zoom:1}).tags.get('0').form,'dot','a card just above leaves room for a mark only');
}

const root=await mkdtemp(path.join(os.tmpdir(),'tinka-dates-')),evidence=process.env.TINKA_EVIDENCE_DIR||await mkdtemp(path.join(os.tmpdir(),'tinka-dates-evidence-'));await mkdir(evidence,{recursive:true});
let browser,server;const errors=[];
try{
  const configPath=path.join(root,'config.json');await main(['init','--config',configPath,'--boards',path.join(root,'boards'),'--label','Dates']);const config=await loadConfig(configPath);
  const op=async(type,data)=>(await applyOperation(config,{type,...data})).result,item=async(boardId,title,x,y)=>(await op('createItem',{boardId,item:{title,content:{kind:'note',text:title}},placement:{x,y,width:300,height:200}}));
  await op('createBoard',{id:'twelve',title:'Look-alikes'});const names=['Delta','Alpha','Charlie','Bravo','Echo','Golf','Foxtrot'],made=[];for(const [i,name] of names.entries())made.push(await item('twelve',name,40+(i%4)*340,60+Math.floor(i/4)*300));
  const nested=await op('createBoard',{id:'inner',title:'Inner board',parentBoardId:'twelve'});await op('createDecoration',{boardId:'inner',decoration:{id:'line',type:'text',text:'Only drawn',x:0,y:0}});
  await op('createBoard',{id:'level',title:'All alike'});await item('level','One',40,60);await item('level','Two',400,60);
  await op('createBoard',{id:'aside',title:'Zebra'});
  server=await listen(config,{port:0});const base=`http://127.0.0.1:${server.address().port}`;browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_EXECUTABLE?{executablePath:process.env.CHROMIUM_EXECUTABLE}:{})});
  const context=await browser.newContext({viewport:{width:1440,height:960}}),page=await context.newPage();await page.clock.setFixedTime(now);page.on('pageerror',error=>errors.push(error.message));const writes=[];page.on('request',request=>{if(request.method()!=='GET')writes.push(request.url());});
  // Known dates, in the shape the server sends; everything else is the real answer.
  const date=(time,basis='recorded',via)=>({at:time,what:[],basis,...(via?{via}:{})}),times=[at(11,6,8),at(11,17,6,27),at(11,17,9,2),at(10,3,9),at(11,22,14,46),at(10,2,9),at(9,1,9)];let withDates=true,levelAt=at(10,20,7,4);
  await page.route(/\/api\/boards\/(twelve|level)(\?|$)/,async route=>{const response=await route.fetch(),json=await response.json();if(!withDates)delete json.changes;else json.changes={items:Object.fromEntries(json.id==='twelve'?made.map((m,i)=>[m.itemId,date(times[i],i===0?'atMost':'recorded')]):Object.keys(json.items).map(id=>[id,date(at(10,20,7,4))])),boards:{level:date(levelAt),twelve:date(at(11,22,14,46)),inner:date(at(8,1,9),'recorded',{type:'item',id:'x',title:'Reader fit'})}};await route.fulfill({response,json});});
  await page.route(/\/api\/workspace\?.*view=home/,async route=>{const response=await route.fetch(),json=await response.json(),when={twelve:at(11,22,14,46),level:at(10,20,7,4),aside:at(11,1,9)};for(const board of json.boards)if(when[board.id])board.changed=date(when[board.id]);await route.fulfill({response,json});});
  const card=name=>page.locator('.workspace-card').filter({hasText:name}).first(),tag=name=>card(name).locator('[data-age]');
  const open=async(id,ready=true)=>{await page.goto(`${base}/boards/${id}/`);await page.locator('.workspace-card').first().waitFor();await page.waitForTimeout(ready?400:700);};
  await open('twelve');
  assert.equal(await tag('Echo').textContent(),'Newest · Nov 22');assert.equal(await tag('Alpha').textContent(),'Nov 17, 6:27 AM');assert.equal(await tag('Charlie').textContent(),'Nov 17, 9:02 AM');assert.equal(await tag('Delta').textContent(),'Nov 6');assert.equal(await page.locator('.age-tag.is-newest').count(),1);
  assert.match(await card('Delta').locator('.workspace-preview-launch,[data-open]').first().getAttribute('aria-label'),/changed no later than November 6, 2026/);
  assert.equal(await page.getByRole('heading',{name:'Inner board',exact:true}).count(),1,'the date is on the button, not in the heading');
  await tag('Delta').hover();await page.getByText(/No later than/).first().waitFor();
  // A tag covers no name, control or other card, from close up to far out.
  const covered=()=>page.evaluate(()=>{const box=el=>el.getBoundingClientRect(),hit=(a,b)=>a.left<b.right-.5&&a.right>b.left+.5&&a.top<b.bottom-.5&&a.bottom>b.top+.5,out=[];const shown=[...document.querySelectorAll('.age-tag')].filter(el=>el.getClientRects().length);
    for(const tag of shown){const own=tag.closest('.workspace-card');for(const other of document.querySelectorAll('.workspace-card'))if(other!==own&&hit(box(tag),box(other)))out.push(`${tag.textContent} on ${other.textContent.trim().slice(0,12)}`);
      const range=document.createRange();for(const el of own.querySelectorAll('h3 button,.workspace-panel-title,[data-item-controls]'))if(el.getClientRects().length){range.selectNodeContents(el);const text=el.matches('[data-item-controls]')?box(el):box(range);if(text.width&&hit(box(tag),text))out.push(`${tag.textContent} on its own ${el.className||el.tagName}`);}}
    return {count:shown.length,out};});
  const zoom=async value=>{const {sliderFromZoom}=await import('../public/canvas-zoom.js');await page.locator('#zoom-slider').evaluate((el,v)=>{el.value=String(v);el.dispatchEvent(new Event('input',{bubbles:true}));},sliderFromZoom(value));await page.waitForTimeout(200);};
  for(const [value,least] of [[1,3],[.5,6],[.2,1]]){await zoom(value);const seen=await covered();assert.deepEqual(seen.out,[],`at ${value}`);assert.ok(seen.count>=least,`${seen.count} tags at ${value}`);await page.screenshot({path:path.join(evidence,`dates-${value*100}.png`)});}
  assert.equal(await page.locator('.age-tag.is-newest:visible').count(),1,'far out the newest is still marked');
  // Farther out no date fits: the older dates go with the newest one's, and the line takes over.
  await zoom(.1);assert.deepEqual(await page.locator('.age-tag:visible').allTextContents(),['']);assert.equal(await page.locator('#age-status').textContent(),'Last changed Nov 22');
  await zoom(1);
  // Grid keeps the board's own order until someone asks for another, and a sort is only a view.
  await page.locator('#board-info-toggle').click();await page.locator('[data-mode=grid]').click();await page.keyboard.press('Escape');await page.locator('[data-grid-sort]').first().waitFor();
  const order=()=>page.locator('.workspace-card').evaluateAll((cards,names)=>cards.map(c=>names.find(n=>c.textContent.includes(n))).filter(Boolean),[...names,'Inner board']);
  assert.equal(await page.locator('[data-grid-sort=board]').getAttribute('aria-pressed'),'true');assert.deepEqual(await order(),[...names,'Inner board']);const seen=await covered();assert.deepEqual(seen.out,[]);assert.equal(seen.count,8);
  await page.locator('[data-grid-sort=changed]').click();assert.deepEqual(await order(),['Echo','Charlie','Alpha','Delta','Bravo','Golf','Foxtrot','Inner board']);
  await page.locator('[data-grid-sort=name]').click();assert.deepEqual(await order(),['Alpha','Bravo','Charlie','Delta','Echo','Foxtrot','Golf','Inner board']);await page.screenshot({path:path.join(evidence,'dates-grid.png')});
  await open('twelve');assert.equal(await page.locator('[data-grid-sort=name]').getAttribute('aria-pressed'),'true','the choice is remembered');assert.deepEqual(await order(),['Alpha','Bravo','Charlie','Delta','Echo','Foxtrot','Golf','Inner board']);await page.locator('[data-grid-sort=board]').click();assert.deepEqual(await order(),[...names,'Inner board']);
  assert.match(await card('Inner board').textContent(),/Drawings only/);
  // Every card the same: no tags, and the board says it once.
  await open('level');assert.equal(await page.locator('.age-tag:visible').count(),0);assert.equal(await page.locator('[data-age-summary]').filter({visible:true}).first().textContent(),'All changed Oct 20, 7:04 AM');
  // The line covers the whole board: something drawn later leaves it out, and undated drawings make it "by".
  await op('createDecoration',{boardId:'level',decoration:{id:'later',type:'text',text:'Drawn just now',x:900,y:60}});levelAt=at(11,6,18);await open('level');const line=()=>page.locator('#age-status').filter({visible:true}).allTextContents();
  assert.deepEqual(await line(),['Cards all Oct 20 · board changed Nov 6'],'a newer drawing makes "All changed" false');assert.equal(await page.locator('.age-tag:visible').count(),0);
  // Without room for the line, the cards say it themselves; with room again, the line does.
  await page.setViewportSize({width:700,height:900});await page.waitForTimeout(300);assert.deepEqual(await line(),[]);assert.deepEqual(await page.locator('.age-tag:visible').allTextContents(),['Oct 20, 7:04 AM','Oct 20, 7:04 AM']);
  await page.setViewportSize({width:1440,height:960});await page.waitForTimeout(300);assert.equal((await line()).length,1);assert.equal(await page.locator('.age-tag:visible').count(),0);
  levelAt=at(10,20,7,4);await open('level');assert.equal(await page.locator('[data-age-summary]').filter({visible:true}).first().textContent(),'All changed by Oct 20, 7:04 AM');
  levelAt=at(10,20,9,30);await open('level');assert.equal(await page.locator('[data-age-summary]').filter({visible:true}).first().textContent(),'All changed by Oct 20','the day, when the minute is not true of everything');
  // No dates from the server: no tags, no errors, and no stand-in date.
  withDates=false;await open('twelve',false);assert.equal(await page.locator('.age-tag:visible').count(),0);assert.doesNotMatch(await card('Echo').locator('[data-open],.workspace-preview-launch').first().getAttribute('aria-label'),/changed/);
  // Home: last changed first, then newest created, then name; the words match the panel's.
  await page.goto(base+'/');await page.locator('.board-card').first().waitFor();const home=()=>page.locator('.board-card h2,.board-card h3').allTextContents().then(list=>list.map(t=>t.trim()).filter(t=>/^(Look-alikes|All alike|Zebra)/.test(t)).map(t=>t.replace(/\s*New$/,'')));
  assert.deepEqual(await home(),['Look-alikes','Zebra','All alike']);assert.equal(await page.locator('[data-sort=updated]').getAttribute('aria-pressed'),'true');assert.deepEqual(await page.locator('.board-card time').allTextContents(),['Nov 22','Nov 1','Oct 20']);const sort=async by=>{await page.locator('#sort-button').click();await page.locator(`[data-sort=${by}]`).click();};
  await sort('created');assert.deepEqual(await home(),['Zebra','All alike','Look-alikes']);await sort('az');assert.deepEqual(await home(),['All alike','Look-alikes','Zebra']);await page.screenshot({path:path.join(evidence,'dates-home.png')});
  assert.equal(await page.locator('#home-find').count(),1);assert.equal(await page.locator('.board-card').filter({hasText:/Created |edited /}).count(),0);
  assert.deepEqual(writes,[],'looking, zooming and sorting write nothing');assert.deepEqual(errors,[]);
  console.log(JSON.stringify({passed:true,evidence}));
}finally{await browser?.close();if(server)await closeAppServer(server);await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});}
