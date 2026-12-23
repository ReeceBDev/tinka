// Headless checks for ⌥←/⌥→ on a board (the opened Tinka's step keys): the selection
// steps one Tinka at a time in the stepper's order, skipping what it skips, and each
// one comes into view (zooming out only for a Tinka too big to fit); nothing selected
// starts at an end; the ends stop; text fields keep the keys. Also: no dots until a
// board is given them, and no focus ring on a clicked zoom-pill button.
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
const root=await mkdtemp(path.join(os.tmpdir(),'tinka-board-step-'));
const evidence=process.env.TINKA_EVIDENCE_DIR||await mkdtemp(path.join(os.tmpdir(),'tinka-board-step-evidence-'));await mkdir(evidence,{recursive:true});
let server,browser,checks=0;const errors=[];
const ok=(value,message)=>{assert.ok(value,message);checks++;};
try{
 const file=path.join(root,'config.json');await main(['init','--config',file,'--boards',path.join(root,'boards'),'--label','Step studio']);const config=await loadConfig(file);
 const op=async(type,fields)=>(await applyOperation(config,{type,...fields})).result;
 await op('createBoard',{id:'steps',title:'Steps'});
 // Spread far apart so most are off screen; review order deliberately differs from position.
 const add=async(title,placement,extra={})=>(await op('createItem',{boardId:'steps',item:{title,content:{kind:'note',text:`${title}.`},...extra},placement})).placementIds[0];
 const p={};
 p.east=await add('East',{x:4200,y:0,width:320,height:220});
 p.west=await add('West',{x:0,y:0,width:320,height:220});
 p.reserved=await add('Reserved slot',{x:900,y:0,width:320,height:220},{build:{state:'reserved',message:'Later.'}});
 p.south=await add('South',{x:0,y:3200,width:320,height:220});
 p.giant=await add('Giant',{x:2400,y:1600,width:4200,height:3000});
 p.middle=await add('Middle',{x:1800,y:600,width:320,height:220});
 const owner=await op('createItem',{boardId:'steps',item:{title:'Board only'},placement:{x:600,y:900,width:320,height:220}});p.boardOnly=owner.placementIds[0];
 await op('createBoard',{itemId:owner.itemIds?.[0]??owner.itemId,title:'Inside',parentBoardId:'steps'});
 p.last=await add('Last',{x:5200,y:2400,width:320,height:220});
 await op('createDecoration',{boardId:'steps',decoration:{type:'region',shape:'rounded',x:300,y:400,width:200,height:140,color:'#f3d36b',text:'A sticky'}});
 const order=[p.west,p.reserved,p.middle,p.boardOnly,p.east,p.giant,p.south,p.last];
 await op('updateBoard',{boardId:'steps',patch:{reviewOrder:order}});
 const sequence=[p.west,p.middle,p.east,p.giant,p.south,p.last];
 await op('createBoard',{id:'cursor',title:'Cursor'});
 const row=[];for(let i=1;i<=8;i++)row.push(await op('createItem',{boardId:'cursor',item:{title:`Row ${i}`,content:{kind:'note',text:`Row ${i}.`}},placement:{x:(i-1)*420,y:0,width:360,height:240}}).then(r=>r.placementIds[0]));
 // Added in a scattered order, seen as two regions of two rows.
 await op('createBoard',{id:'seen',title:'Seen'});
 const s={};for(const [name,x,y] of [['b4',1300,340],['a3',40,360],['b1',900,60],['a1',40,40],['a4',440,330],['b3',900,340],['a2',440,70],['b2',1300,40]])
  s[name]=(await op('createItem',{boardId:'seen',item:{title:`Seen ${name}`,content:{kind:'note',text:name}},placement:{x,y,width:360,height:240}})).placementIds[0];
 for(const x of [860,0])await op('createDecoration',{boardId:'seen',decoration:{type:'region',x,y:0,width:840,height:640,color:'#e8e2d0',text:''}});
 await op('createBoard',{id:'plain',title:'Plain'});await op('createItem',{boardId:'plain',item:{title:'One'},placement:{x:0,y:0,width:320,height:220}});
 server=await listen(config,{port:0});const base=`http://127.0.0.1:${server.address().port}`;
 browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_EXECUTABLE?{executablePath:process.env.CHROMIUM_EXECUTABLE}:{})});
 const context=await browser.newContext({viewport:{width:1244,height:820},colorScheme:'light',reducedMotion:'reduce'});
 const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
 const open=async id=>{await page.goto(base+`/boards/${id}/`,{waitUntil:'load'});await page.locator('.workspace-card').first().waitFor();
  if(await page.locator('[data-mode="canvas"]').getAttribute('aria-pressed')!=='true'){await page.locator('#board-info-toggle').click();await page.locator('[data-mode="canvas"]').click();await page.keyboard.press('Escape');}
  await page.waitForTimeout(150);};
 const selected=()=>page.evaluate(()=>[...document.querySelectorAll('#world .workspace-card.selected')].map(c=>c.dataset.placement));
 const zoom=()=>page.evaluate(()=>new DOMMatrix(getComputedStyle(document.getElementById('world')).transform).a);
 // Fully inside the canvas, left of an open map.
 const inView=id=>page.evaluate(id=>{const v=document.getElementById('viewport').getBoundingClientRect(),map=document.getElementById('board-map');
  const right=map&&!map.hidden&&map.offsetWidth?map.getBoundingClientRect().left:v.right;const r=document.querySelector(`.workspace-card[data-placement="${id}"]`).getBoundingClientRect();
  return r.left>=v.left-1&&r.top>=v.top-1&&r.right<=right+1&&r.bottom<=v.bottom+1;},id);
 const step=async key=>{await page.keyboard.press(key);await page.waitForTimeout(60);};

 await open('steps');
 ok(!(await inView(p.east))&&!(await inView(p.last)),'Some Tinkas start off screen');
 // Nothing selected: ⌥→ starts at the first Tinka in stepper order.
 await step('Alt+ArrowRight');
 assert.deepEqual(await selected(),[sequence[0]]);checks++;
 ok(await inView(sequence[0]),'The first Tinka is in view');
 // Five more presses: five successive Tinkas, one at a time, each in view; reserved and board-only are skipped.
 const zoom0=await zoom();
 for(let i=1;i<=5;i++){
  await step('Alt+ArrowRight');
  assert.deepEqual(await selected(),[sequence[i]],`Press ${i} selects ${sequence[i]}`);checks++;
  ok(await inView(sequence[i]),`Tinka ${i+1} of ${sequence.length} ends in view`);
  if(sequence[i]===p.giant)ok(await zoom()<zoom0,'A Tinka too big to fit zooms out just enough');
  else ok(Math.abs(await zoom()-zoom0)<1e-6,`Tinka ${i+1} keeps (or returns to) the zoom stepping began at: ${await zoom()} vs ${zoom0}`);
 }
 await page.screenshot({path:path.join(evidence,'board-step-1244-last.png')});
 // The end stops, as the opened Tinka's stepper does.
 await step('Alt+ArrowRight');
 assert.deepEqual(await selected(),[p.last]);checks++;
 ok(await page.locator('#view-announce').textContent()==='Last Tinka on this board','The end is announced');
 // ⌥← goes back.
 await step('Alt+ArrowLeft');
 assert.deepEqual(await selected(),[sequence[4]]);checks++;
 ok(await inView(sequence[4]),'Stepping back brings it into view');
 // Escape clears the selection; ⌥← then continues from the board's current Tinka.
 await page.keyboard.press('Escape');assert.deepEqual(await selected(),[]);checks++;
 await step('Alt+ArrowLeft');assert.deepEqual(await selected(),[sequence[3]]);checks++;
 // With no current Tinka (a fresh tab), ⌥← starts at the last.
 await page.keyboard.press('Escape');
 await page.evaluate(()=>{for(const k of Object.keys(sessionStorage))if(k.endsWith('/step-cursor'))sessionStorage.removeItem(k);});await open('steps');
 await step('Alt+ArrowLeft');assert.deepEqual(await selected(),[p.last]);checks++;
 // From a selected board-only Tinka (the stepper skips it), next is the one after it.
 await page.keyboard.press('Escape');
 await page.locator(`.workspace-card[data-placement="${p.boardOnly}"] [data-placement-select]`).evaluate(b=>b.click());
 assert.deepEqual(await selected(),[p.boardOnly]);
 await step('Alt+ArrowRight');assert.deepEqual(await selected(),[p.east]);checks++;
 // The same order as the opened Tinka: open the third and read its stepper.
 await page.keyboard.press('Escape');
 await page.locator(`.workspace-card[data-placement="${sequence[0]}"] [data-placement-select]`).evaluate(b=>b.click());
 for(let i=0;i<2;i++)await step('Alt+ArrowRight');
 assert.deepEqual(await selected(),[sequence[2]]);checks++;
 await page.keyboard.press('Enter');
 await page.locator('#reader-dialog[open]').waitFor();
 await page.waitForFunction(()=>document.getElementById('reader-count').textContent.trim()!=='');
 assert.equal((await page.locator('#reader-count').textContent()).trim(),`3 / ${sequence.length}`);checks++;
 await page.keyboard.press('Escape');await page.locator('#reader-dialog').waitFor({state:'hidden'}).catch(()=>{});await page.waitForTimeout(200);
 // Typing in a text field never steps.
 await page.locator('#chrome-search').click();
 const search=page.locator('#navigator-query');await search.click();
 const before=await selected();
 await page.keyboard.press('Alt+ArrowRight');await page.waitForTimeout(60);
 assert.deepEqual(await selected(),before,'⌥→ in a text field leaves the selection');checks++;
 await page.keyboard.press('Escape');

 // Dots: off on a board nobody has chosen for; an explicit choice is kept.
 await open('plain');
 const pattern=()=>page.evaluate(()=>({value:document.getElementById('viewport').dataset.canvasPattern,image:getComputedStyle(document.getElementById('viewport')).backgroundImage}));
 let pat=await pattern();
 ok(pat.value==='plain'&&pat.image==='none',`A fresh board has no dots: ${JSON.stringify(pat)}`);
 await page.locator('#zoom-menu-toggle').click();
 ok(await page.locator('#zoom-menu [data-canvas-pattern="plain"]').getAttribute('aria-pressed')==='true','The zoom menu shows Plain chosen');
 await page.locator('#zoom-menu [data-canvas-pattern="dots"]').click();await page.keyboard.press('Escape');
 await open('plain');
 pat=await pattern();
 ok(pat.value==='dots'&&pat.image.includes('radial-gradient'),`An explicit Dots choice is kept: ${JSON.stringify(pat)}`);
 await page.locator('#board-info-toggle').click();
 ok(await page.locator('#board-info [data-canvas-pattern="dots"]').getAttribute('aria-pressed')==='true','The Inspector shows Dots chosen');
 await page.keyboard.press('Escape');await page.waitForTimeout(100);
 await page.screenshot({path:path.join(evidence,'board-dots-1244-light.png')});

 // Focus rings: a clicked zoom-pill button shows none, even after a key; Tab focus does.
 const ring=sel=>page.evaluate(sel=>{const e=document.querySelector(sel);return {focused:document.activeElement===e,outline:getComputedStyle(e).outlineStyle};},sel);
 for(const sel of ['#board-map-toggle','#fit','#zoom-plus']){
  await page.locator(sel).click();await page.keyboard.press('Shift');
  const r=await ring(sel);ok(r.focused&&r.outline==='none',`${sel} clicked then a key: focused, no ring (${JSON.stringify(r)})`);
  if(sel==='#board-map-toggle'&&await page.locator('#board-map').isVisible())await page.locator('#board-map-toggle').click();
 }
 // A panel opened with the mouse and closed with Escape hands focus back without a ring.
 await page.locator('#board-info-toggle').click();await page.keyboard.press('Escape');
 const back=await ring('#board-info-toggle');ok(back.focused&&back.outline==='none',`Escape back to a clicked toggle shows no ring: ${JSON.stringify(back)}`);
 await page.locator('#zoom-plus').click();
 await page.keyboard.press('Shift+Tab');
 const tabbed=await page.evaluate(()=>({id:document.activeElement.id,outline:getComputedStyle(document.activeElement).outlineStyle}));
 ok(tabbed.id==='zoom-menu-toggle'&&tabbed.outline==='solid',`Tab focus keeps its ring: ${JSON.stringify(tabbed)}`);
 // The board remembers the current Tinka: open 4, step inside to 6, go back; ⌥→ is 7, ⌥← is 5.
 await open('cursor');
 const pick=async n=>{await page.locator(`.workspace-card[data-placement="${row[n-1]}"] [data-placement-select]`).evaluate(b=>b.click());await page.waitForTimeout(60);};
 const openAndStep=async()=>{await page.locator(`.workspace-card[data-placement="${row[3]}"] [data-open]`).first().evaluate(b=>b.click());await page.locator('#reader-dialog[open]').waitFor();
  await page.waitForFunction(()=>document.getElementById('reader-count').textContent.trim()==='4 / 8');
  await page.keyboard.press('Alt+ArrowRight');await page.keyboard.press('Alt+ArrowRight');
  await page.waitForFunction(()=>document.getElementById('reader-count').textContent.trim()==='6 / 8');
  await page.keyboard.press('Escape');await page.locator('#reader-dialog').waitFor({state:'hidden'});await page.waitForTimeout(300);};
 await openAndStep();
 assert.deepEqual(await selected(),[],'Back on the board nothing stays selected (unchanged)');checks++;
 await step('Alt+ArrowRight');assert.deepEqual(await selected(),[row[6]],'⌥→ continues after the Tinka last viewed (7)');checks++;
 await openAndStep();
 await step('Alt+ArrowLeft');assert.deepEqual(await selected(),[row[4]],'⌥← goes to the one before it (5)');checks++;
 // A plain click on empty canvas clears the selection but not the cursor; a reload keeps it too.
 await page.keyboard.press('Escape');
 const vpBox=await page.locator('#viewport').boundingBox();await page.mouse.click(vpBox.x+vpBox.width/2,vpBox.y+vpBox.height-120);await page.waitForTimeout(60);
 assert.deepEqual(await selected(),[]);
 await step('Alt+ArrowRight');assert.deepEqual(await selected(),[row[5]],'After clicking empty canvas, ⌥→ continues from the cursor (5 → 6)');checks++;
 await page.keyboard.press('Escape');await open('cursor');
 await step('Alt+ArrowRight');assert.deepEqual(await selected(),[row[6]],'The cursor survives a reload in this tab (6 → 7)');checks++;
 // An explicit selection wins over the cursor.
 await page.keyboard.press('Escape');await pick(2);
 await step('Alt+ArrowRight');assert.deepEqual(await selected(),[row[2]],'An explicit selection wins (2 → 3)');checks++;

 // With no order set, Next goes to the next one seen: region by region, row by row, inside and on the board.
 const nameOf=id=>Object.keys(s).find(n=>s[n]===id),saved=async()=>(await (await fetch(base+'/api/boards/seen')).json()).reviewOrder;
 const walk=async()=>{await open('seen');await page.evaluate(()=>{for(const k of Object.keys(sessionStorage))if(k.endsWith('/step-cursor'))sessionStorage.removeItem(k);});await open('seen');
  const out=[];for(let i=0;i<8;i++){await step('Alt+ArrowRight');out.push(nameOf((await selected())[0]));}await page.keyboard.press('Escape');return out.join(' ');};
 const asSeen='a1 a2 a3 a4 b1 b2 b3 b4';
 assert.equal(await walk(),asSeen,'⌥→ follows the board as seen');checks++;
 await page.locator(`.workspace-card[data-placement="${s.a2}"] [data-open]`).first().evaluate(b=>b.click());await page.locator('#reader-dialog[open]').waitFor();
 await page.waitForFunction(()=>document.getElementById('reader-count').textContent.trim()==='2 / 8');
 ok((await page.locator('#reader-next').getAttribute('title')).startsWith('Next: Seen a3'),'Next in an opened Tinka names the one seen next');
 await page.keyboard.press('Escape');await page.locator('#reader-dialog').waitFor({state:'hidden'});
 // The Grid lays Tinkas out in the saved order: stepping there goes card by card, on the board and in an opened Tinka.
 await page.locator('#board-info-toggle').click();await page.locator('[data-mode="grid"]').click();await page.keyboard.press('Escape');await page.waitForTimeout(150);
 const inGrid=await page.evaluate(()=>[...document.querySelectorAll('#world .workspace-card')].map(c=>({id:c.dataset.placement,r:c.getBoundingClientRect()})).sort((a,b)=>Math.abs(a.r.top-b.r.top)>20?a.r.top-b.r.top:a.r.left-b.r.left).map(c=>c.id));
 assert.equal(inGrid.map(nameOf).join(' '),'b4 a3 b1 a1 a4 b3 a2 b2','The Grid shows the order of adding');checks++;
 await page.evaluate(id=>document.querySelector(`.workspace-card[data-placement="${id}"] [data-placement-select]`).click(),inGrid[0]);
 const gridSteps=[nameOf((await selected())[0])];for(let i=1;i<8;i++){await step('Alt+ArrowRight');gridSteps.push(nameOf((await selected())[0]));}
 assert.deepEqual(gridSteps,inGrid.map(nameOf),'⌥→ in the Grid goes to the next card');checks++;
 await page.locator(`.workspace-card[data-placement="${inGrid[2]}"] [data-open]`).first().evaluate(b=>b.click());await page.locator('#reader-dialog[open]').waitFor();
 await page.waitForFunction(()=>document.getElementById('reader-count').textContent.trim()==='3 / 8');
 await page.locator('#reader-next').click();await page.waitForFunction(()=>document.getElementById('reader-count').textContent.trim()==='4 / 8');
 assert.equal((await page.locator('#reader-name').textContent()).trim(),`Seen ${nameOf(inGrid[3])}`,'Next opened from the Grid is the next card');checks++;
 await page.keyboard.press('Escape');await page.locator('#reader-dialog').waitFor({state:'hidden'});
 // An older link to a tile that is only a board opens that board, in a new tab and in one already here.
 for(const here of [false,true]){
  if(here){await open('steps');await page.evaluate(id=>{location.hash=`#items/${id}`;},p.boardOnly);}else await page.goto(base+`/boards/steps/#items/${p.boardOnly}`);
  await page.waitForURL(url=>/^\/boards\/(?!steps\/)[^/]+\/$/.test(url.pathname)&&!url.hash);
  ok(await page.locator('#reader-dialog').isHidden(),`An old board link opens the board (${here?'same tab':'new tab'})`);
 }
 // Setting an order keeps it; what is added later comes last; it can be given back to the board.
 const orderDialog=async()=>{await open('seen');await page.locator('#board-info-toggle').click();await page.getByRole('button',{name:'Comparison order…',exact:true}).click();await page.locator('#workspace-order').waitFor();};
 const closed=()=>page.getByRole('dialog',{name:'Comparison order',exact:true}).waitFor({state:'detached'});
 await orderDialog();
 ok((await page.locator('.workspace-order-row').first().textContent()).includes('Seen a1'),'The order form starts from what is seen');
 ok(await page.locator('[data-order-seen]').count()===0,'With no order set there is nothing to give back');
 await page.locator('[data-down="0"]').click();await page.getByRole('button',{name:'Save order',exact:true}).click();await closed();
 assert.deepEqual((await saved()).map(nameOf),'a2 a1 a3 a4 b1 b2 b3 b4'.split(' '));checks++;
 assert.equal(await walk(),'a2 a1 a3 a4 b1 b2 b3 b4','A set order stays in force');checks++;
 await orderDialog();await page.locator('[data-order-seen]').click();await closed();
 assert.equal(await walk(),asSeen,'Following the board again');checks++;

 // Hold Z while drawing a selection box: releasing zooms to the box (Fit selection's margin), once.
 await open('steps');
 const viewNow=()=>page.evaluate(()=>{const m=new DOMMatrix(getComputedStyle(document.getElementById('plane')).transform);return {zoom:new DOMMatrix(getComputedStyle(document.getElementById('world')).transform).a,x:m.e,y:m.f};});
 await page.keyboard.press('Shift+1');await page.waitForTimeout(80);
 const vp=await page.locator('#viewport').boundingBox();
 const start={x:vp.x+vp.width*.3,y:vp.y+vp.height*.3},end={x:vp.x+vp.width*.55,y:vp.y+vp.height*.6};
 // The drawn box in board units, read from the same transform the page uses.
 const boxBoard=await page.evaluate(([a,b])=>{const w=document.getElementById('world').getBoundingClientRect(),z=new DOMMatrix(getComputedStyle(document.getElementById('world')).transform).a;
  return {cx:((a.x+b.x)/2-w.left)/z,cy:((a.y+b.y)/2-w.top)/z,w:Math.abs(b.x-a.x)/z,h:Math.abs(b.y-a.y)/z};},[start,end]);
 const beforeArea=await viewNow();
 await page.mouse.move(start.x,start.y);await page.keyboard.down('z');await page.mouse.down();
 await page.mouse.move((start.x+end.x)/2,(start.y+end.y)/2,{steps:4});
 await page.keyboard.down('z');await page.keyboard.down('z');// key repeat while held
 const during=await viewNow();
 ok(during.zoom===beforeArea.zoom&&during.x===beforeArea.x&&during.y===beforeArea.y,'No zoom happens while the box is being drawn, Z held and repeating');
 ok(await page.evaluate(()=>document.body.classList.contains('workspace-box-zoom')&&/Zoom here/.test(document.getElementById('workspace-marquee-count')?.textContent||'')),'The box says it will zoom');
 await page.mouse.move(end.x,end.y,{steps:4});await page.mouse.up();await page.waitForTimeout(80);
 const zoomed=await viewNow();
 await page.keyboard.up('z');await page.waitForTimeout(80);
 const afterRelease=await viewNow();
 ok(afterRelease.zoom===zoomed.zoom&&afterRelease.x===zoomed.x,'Letting go of Z afterwards does nothing more');
 const centre=await page.evaluate(({cx,cy})=>{const w=document.getElementById('world').getBoundingClientRect(),z=new DOMMatrix(getComputedStyle(document.getElementById('world')).transform).a,v=document.getElementById('viewport').getBoundingClientRect(),map=document.getElementById('board-map');
  const right=map&&!map.hidden&&map.offsetWidth&&innerWidth>720?map.offsetWidth+24:0;return {x:w.left+cx*z,y:w.top+cy*z,ax:v.left+(v.width-right)/2,ay:v.top+v.height/2};},boxBoard);
 ok(Math.abs(centre.x-centre.ax)<2&&Math.abs(centre.y-centre.ay)<2,`The drawn box is centred in the canvas: ${JSON.stringify(centre)}`);
 const area=await page.evaluate(()=>{const v=document.getElementById('viewport'),map=document.getElementById('board-map');return {w:v.clientWidth-(map&&!map.hidden&&map.offsetWidth&&innerWidth>720?map.offsetWidth+24:0),h:v.clientHeight};});
 const expected=Math.min((area.w-96)/boxBoard.w,(area.h-96)/boxBoard.h);
 ok(Math.abs(zoomed.zoom-expected)<1e-3,`The zoom fits the box with Fit selection's margin: ${zoomed.zoom} vs ${expected}`);
 ok(zoomed.zoom>beforeArea.zoom,'Zoomed in to the box');
 ok(await page.locator('#view-back').isVisible(),'Back is offered after the zoom');
 await page.locator('#view-back').click();await page.waitForTimeout(80);
 const returned=await viewNow();
 ok(Math.abs(returned.zoom-beforeArea.zoom)<1e-9&&Math.abs(returned.x-beforeArea.x)<1&&Math.abs(returned.y-beforeArea.y)<1,'Back returns to the view before the zoom');
 // Tiny boxes with Z or F held are clicks: nothing moves, and F's release does not fit.
 for(const k of ['z','f']){await page.mouse.move(start.x,start.y);await page.keyboard.down(k);await page.mouse.down();await page.mouse.move(start.x+10,start.y+8,{steps:3});await page.mouse.up();await page.keyboard.up(k);await page.waitForTimeout(60);
  const tiny=await viewNow();ok(tiny.zoom===returned.zoom&&tiny.x===returned.x,`A tiny box with ${k.toUpperCase()} held moves nothing`);}
 // A bare Z tap does nothing on a board.
 await page.keyboard.press('z');await page.waitForTimeout(60);
 {const v=await viewNow();ok(v.zoom===returned.zoom&&v.x===returned.x,'A bare Z tap does nothing');}
 // Hold F: fit what the box selected, exactly as Fit selection would.
 await page.keyboard.press('Escape');await page.keyboard.press('Shift+1');await page.waitForTimeout(60);
 const cards=await page.evaluate(()=>[...document.querySelectorAll('#world .workspace-card')].map(c=>{const r=c.getBoundingClientRect();return {id:c.dataset.placement,x:r.x,y:r.y,r:r.right,b:r.bottom};}));
 const wb=cards.find(c=>c.id===p.west),mb=cards.find(c=>c.id===p.middle);
 const fStart={x:Math.min(wb.x,mb.x)-6,y:Math.min(wb.y,mb.y)-6},fEnd={x:Math.max(wb.r,mb.r)+6,y:Math.max(wb.b,mb.b)+6};
 const fBefore=await viewNow();
 await page.mouse.move(fStart.x,fStart.y);await page.keyboard.down('f');await page.mouse.down();await page.mouse.move((fStart.x+fEnd.x)/2,(fStart.y+fEnd.y)/2,{steps:4});
 const label=await page.locator('#workspace-marquee-count').textContent();
 await page.mouse.move(fEnd.x,fEnd.y,{steps:4});
 ok(/^Fit \d+ selected$/.test(await page.locator('#workspace-marquee-count').textContent()),`Hold F says what it will fit: ${label} → ${await page.locator('#workspace-marquee-count').textContent()}`);
 await page.mouse.up();await page.waitForTimeout(60);await page.keyboard.up('f');await page.waitForTimeout(60);
 const fitted=await viewNow();const boxSel=await selected();
 ok(boxSel.length>=1&&boxSel.includes(p.middle),`The box selected as usual: ${boxSel.length}`);
 ok(fitted.zoom!==fBefore.zoom||fitted.x!==fBefore.x,'Hold F with items fits them');
 await page.locator('#view-back').click();await page.waitForTimeout(60);await page.keyboard.press('Shift+2');await page.waitForTimeout(60);
 const viaShift2=await viewNow();
 ok(Math.abs(viaShift2.zoom-fitted.zoom)<1e-9&&Math.abs(viaShift2.x-fitted.x)<1&&Math.abs(viaShift2.y-fitted.y)<1,'…exactly as Fit selection (⇧2) frames that selection');
 // Hold F over empty canvas: nothing selected, nothing moves.
 await page.keyboard.press('Escape');await page.keyboard.press('Shift+1');await page.waitForTimeout(60);
 const vb=await page.locator('#viewport').boundingBox();const eStart={x:vb.x+vb.width-260,y:vb.y+20},eEnd={x:vb.x+vb.width-200,y:vb.y+80};
 const emptyBefore=await viewNow();
 await page.mouse.move(eStart.x,eStart.y);await page.keyboard.down('f');await page.mouse.down();await page.mouse.move(eEnd.x,eEnd.y,{steps:5});
 const nothing=await page.locator('#workspace-marquee-count').textContent();
 await page.mouse.up();await page.keyboard.up('f');await page.waitForTimeout(60);
 const emptyAfter=await viewNow();
 ok(nothing==='Nothing to fit'&&emptyAfter.zoom===emptyBefore.zoom&&emptyAfter.x===emptyBefore.x&&emptyAfter.y===emptyBefore.y,`Hold F over empty canvas: "${nothing}", the view stays`);
 // A plain F tap still fits (the board, with nothing selected).
 await page.keyboard.press('Escape');await page.locator('#zoom-plus').click();await page.locator('#zoom-plus').click();
 const zoomedIn=await viewNow();await page.keyboard.press('f');await page.waitForTimeout(60);
 ok((await viewNow()).zoom<zoomedIn.zoom,'A plain F tap still fits');

 // With motion the step glides there rather than jumping.
 const moving=await browser.newContext({viewport:{width:1244,height:820},colorScheme:'dark'});const mp=await moving.newPage();mp.on('pageerror',e=>errors.push(e.message));
 await mp.goto(base+'/boards/steps/',{waitUntil:'load'});await mp.locator('.workspace-card').first().waitFor();await mp.waitForTimeout(150);
 const plane=()=>mp.evaluate(()=>new DOMMatrix(getComputedStyle(document.getElementById('plane')).transform).e);
 await mp.keyboard.press('Alt+ArrowRight');await mp.keyboard.press('Alt+ArrowRight');const startX=await plane();await mp.waitForTimeout(80);const midX=await plane();await mp.waitForTimeout(500);const endX=await plane();
 ok(midX!==endX&&startX!==endX,`The view glides to the next Tinka: ${startX} → ${midX} → ${endX}`);
 await mp.screenshot({path:path.join(evidence,'board-step-1244-dark.png')});
 await moving.close();
 assert.deepEqual(errors,[]);checks++;
 console.log(`Board step browser checks passed: ${checks} assertions. Evidence: ${evidence}`);
}finally{await browser?.close();if(server)await closeAppServer(server);await rm(root,{recursive:true,force:true});}
