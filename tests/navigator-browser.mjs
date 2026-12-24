// The left panel, headless and read-only: opening by hover, holding, leaving, the three views, search and landing on a card.
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {main} from '../cli.mjs';
import {loadConfig} from '../lib/config.mjs';
import {applyOperation,getBoardSnapshot} from '../lib/workspace.mjs';
import {listen,closeAppServer} from '../server.mjs';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE?pathToFileURL(process.env.PLAYWRIGHT_MODULE).href:'playwright');
const root=await mkdtemp(path.join(os.tmpdir(),'tinka-navigator-'));
const evidence=process.env.TINKA_EVIDENCE_DIR||await mkdtemp(path.join(os.tmpdir(),'tinka-navigator-evidence-'));await mkdir(evidence,{recursive:true});
let server,browser;const errors=[];
try{
 const file=path.join(root,'config.json');await main(['init','--config',file,'--boards',path.join(root,'boards'),'--label','Inside the Cell']);const config=await loadConfig(file);
 const op=async(type,fields)=>(await applyOperation(config,{type,...fields})).result;
 const top=await op('createBoard',{id:'project',title:'Inside the Cell'}),child=await op('createBoard',{id:'research',title:'Research and references',parentBoardId:top.boardId}),deep=await op('createBoard',{id:'slides',title:'Presentation slides',parentBoardId:child.boardId}),other=await op('createBoard',{id:'production',title:'Production desk',parentBoardId:top.boardId});
 const assets=path.join(config.boardsRoot,'assets');await mkdir(assets);
 await writeFile(path.join(assets,'slide.html'),'<!doctype html><style>body{margin:0;background:#21394b;color:#f7fbff;font:22px/1.5 system-ui;padding:35px}h1{font-size:39px;line-height:1.15}p{max-width:26em}.roles{border-top:2px solid #cde2b8;padding-top:20px;color:#cde2b8}</style><h1>One Director.<br>Clear responsibility.</h1><p>Each admitted outcome has one responsible Request Manager.</p><p class="roles">Assign → Build → Review</p>');
 await writeFile(path.join(assets,'notes.md'),'# Cycle notes\n\nOne persistent Director forms a temporary cycle team.');
 await writeFile(path.join(assets,'diagram.svg'),'<svg xmlns="http://www.w3.org/2000/svg" width="500" height="280"><rect width="500" height="280" fill="#e7eddf"/><text x="35" y="70" font-size="27" fill="#40562c">Director → Request Manager</text><path d="M60 110H440V220H60Z" fill="none" stroke="#526739" stroke-width="3"/><text x="100" y="175" font-size="24" fill="#40562c">Temporary cycle team</text></svg>');
 await op('updateWorkspace',{patch:{resourceRoots:{assets:{path:'../assets'}}}});
 const target=await op('createItem',{boardId:deep.boardId,item:{title:'Director pattern — slide 07',description:'Responsibilities and the temporary cycle team',content:{kind:'html',resource:{rootId:'assets',path:'slide.html'}}},placement:{x:2400,y:1700,width:602,height:446,presentation:{mode:'panel',viewport:{width:600,height:400}}}});
 await op('createItem',{boardId:deep.boardId,item:{title:'Cycle team diagram',content:{kind:'image',resource:{rootId:'assets',path:'diagram.svg'}}},placement:{x:40,y:70,width:300,height:300}});
 await op('createItem',{boardId:deep.boardId,item:{title:'Cycle notes',content:{kind:'markdown',resource:{rootId:'assets',path:'notes.md'}}},placement:{x:400,y:70,width:300,height:250}});
 await op('createItem',{boardId:top.boardId,item:{title:'Opening thought',content:{kind:'note',text:'One system, many responsibilities.'}},placement:{x:50,y:60,width:300,height:280}});
 await op('reference',{sourceBoardId:child.boardId,placementIds:deep.placementIds,targetBoardId:other.boardId});
 // Text drawn on a board is found too.
 await op('createDecoration',{boardId:other.boardId,decoration:{id:'drawn-words',type:'text',text:'Lighting checklist for the studio',x:900,y:900,width:300,height:60}});
 const before=await Promise.all([top,child,deep,other].map(b=>getBoardSnapshot(config,b.boardId)));
 server=await listen(config,{port:0});const base=`http://127.0.0.1:${server.address().port}`;browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_EXECUTABLE?{executablePath:process.env.CHROMIUM_EXECUTABLE}:{})});const page=await browser.newPage({viewport:{width:1440,height:960}});page.on('pageerror',error=>errors.push(error.message));
 const panel=page.locator('#project-navigator'),toggle=page.locator('#project-navigator-toggle'),query=page.locator('#navigator-query'),view=name=>page.locator(`[data-nav-view=${name}]`),filter=name=>page.locator(`[data-nav-filter=${name}]`);
 const writes=[];page.on('request',request=>{if(!['GET','HEAD'].includes(request.method())&&!request.url().endsWith('/pictures'))writes.push(request.url());});
 const state=()=>panel.evaluate(el=>el.dataset.state),focused=()=>page.evaluate(()=>document.activeElement?.id||document.activeElement?.closest('[data-placement]')?.dataset.placement||document.activeElement?.tagName);
 const go=async(id,suffix='')=>{await page.goto(`${base}/boards/${id}/${suffix}`);await page.locator('.workspace-card').first().waitFor();await page.mouse.move(900,600);};
 const icon=async(target=toggle)=>{const b=await target.boundingBox();return [b.x+b.width/2,b.y+b.height/2];};
 const peek=async()=>{await page.mouse.move(...await icon());await page.waitForFunction(()=>document.getElementById('project-navigator').dataset.state==='peek');await page.locator('.navigator-row:visible').first().waitFor();};
 const closed=()=>page.waitForFunction(()=>document.getElementById('project-navigator').hidden,null,{timeout:2000});
 const find=async text=>{await query.fill(text);await page.waitForFunction(()=>!document.getElementById('project-navigator').hasAttribute('aria-busy'));await page.waitForTimeout(220);await page.waitForFunction(()=>!document.getElementById('project-navigator').hasAttribute('aria-busy'));};
 const titles=()=>page.locator('.navigator-go:visible').evaluateAll(list=>list.map(el=>el.firstChild.nodeType===3&&!el.querySelector('mark')?el.firstChild.nodeValue:[...el.childNodes].filter(n=>!n.classList?.contains('sr-only')).map(n=>n.textContent).join('')));

 // Hover opens after the delay, never sooner, and never takes the typing focus.
 await go('slides');await page.locator('#viewport').focus();
 await page.mouse.move(...await icon());await page.waitForTimeout(60);assert.equal(await panel.isVisible(),false,'not at once');await page.mouse.move(300,26);await page.waitForTimeout(260);assert.equal(await panel.isVisible(),false,'sweeping past does not open it');
 await peek();assert.equal(await focused(),'viewport','focus stays where it was');assert.equal(await toggle.getAttribute('aria-expanded'),'true');assert.equal(await toggle.getAttribute('aria-label'),'Recent and find');assert.equal(await panel.getAttribute('aria-modal'),'false');
 assert.deepEqual(await page.locator('.navigator-views button').allTextContents(),['Recent','This board','All boards']);assert.equal(await view('recent').getAttribute('aria-pressed'),'true');
 // Leaving closes it; the diagonal from the icon to the panel, and the strip by the window's edge, do not.
 await page.mouse.move(900,600,{steps:3});await closed();
 await peek();const [ix,iy]=await icon();const box=await panel.boundingBox();
 for(let i=1;i<=10;i++){await page.mouse.move(ix+(box.x+box.width-40-ix)*i/10,iy+(box.y+70-iy)*i/10);await page.waitForTimeout(45);}
 assert.equal(await panel.isVisible(),true,'a diagonal move keeps it');await page.mouse.move(2,500,{steps:3});await page.waitForTimeout(450);assert.equal(await panel.isVisible(),true,'the edge strip counts as staying');
 // Opening a run or switching view does not hold it open, and leaves the typing focus alone.
 await page.mouse.move(200,300);const run=page.locator('[data-nav-open=slides]');const runBox=await run.boundingBox();assert.ok(runBox.height>=32,`the run control is ${runBox.height}px tall`);
 // A run opened at the bottom edge scrolls just enough to be seen, and its own row stays in view.
 await page.setViewportSize({width:1440,height:420});await page.waitForTimeout(100);await page.locator('.navigator-content').evaluate(el=>{const row=el.querySelector('[data-nav-key=recent-slides]').getBoundingClientRect(),box=el.getBoundingClientRect();el.scrollTop=0;el.style.paddingTop=`${Math.max(0,box.bottom-row.bottom)}px`;el.scrollTop+=el.querySelector('[data-nav-key=recent-slides]').getBoundingClientRect().bottom-box.bottom;});
 const low=await run.boundingBox();await page.mouse.click(low.x+8,low.y+low.height/2);await page.locator('#navigator-run-slides a').first().waitFor();await page.waitForTimeout(100);
 const runView=await page.locator('.navigator-content').evaluate(el=>{const b=el.getBoundingClientRect(),r=el.querySelector('#navigator-run-slides').getBoundingClientRect(),t=el.querySelector('[data-nav-open=slides]').getBoundingClientRect();return {gap:r.bottom-b.bottom,top:t.top-b.top,height:b.height};});assert.ok(runView.gap<=1,`the opened run is in view: ${JSON.stringify(runView)}`);assert.ok(runView.top>=0,'the control stays in view');
 await run.click();await page.locator('.navigator-content').evaluate(el=>{el.style.paddingTop='';});await page.setViewportSize({width:1440,height:960});await page.mouse.move(200,300);
 await run.click();await page.locator('#navigator-run-slides a').first().waitFor();assert.equal(await page.locator('#navigator-run-slides li').count(),3);assert.equal(page.url(),base+'/boards/slides/');
 await view('here').click();await page.locator('[data-nav-list=here] .navigator-row').first().waitFor();assert.equal(await state(),'peek');assert.equal(await focused(),'viewport');
 await page.mouse.move(1000,600,{steps:3});await closed();
 // Never with a button held, and a button pressed while waiting cancels it.
 await page.mouse.move(700,700);await page.mouse.down();await page.mouse.move(...await icon(),{steps:4});await page.waitForTimeout(350);assert.equal(await panel.isVisible(),false,'not while a button is held');await page.mouse.up();await page.mouse.move(900,600);
 // A card being dragged to the corner does not open it either.
 const cardBox=await page.locator('.workspace-card').filter({hasText:'Cycle notes'}).boundingBox();await page.mouse.move(cardBox.x+60,cardBox.y+20);await page.mouse.down();await page.mouse.move(cardBox.x+90,cardBox.y+60,{steps:3});await page.mouse.move(...await icon(),{steps:4});await page.waitForTimeout(350);assert.equal(await panel.isVisible(),false,'not while dragging a card');await page.keyboard.press('Escape');await page.mouse.up();writes.length=0;
 // Typing in a note keeps its focus and its text while the panel shows.
 await page.evaluate(()=>{const el=document.createElement('textarea');el.id='qa-typing';document.body.append(el);el.focus();});await page.keyboard.type('one ');await page.mouse.move(900,600);await peek();await page.keyboard.type('two');await view('tree').click();await page.keyboard.type(' three');
 assert.equal(await page.locator('#qa-typing').inputValue(),'one two three');await page.keyboard.press('Escape');await closed();assert.equal(await focused(),'qa-typing','Escape closes a peek without moving focus');await page.locator('#qa-typing').evaluate(el=>el.remove());

 // With no field in use, typing over a peek goes to its search from the first character, and nothing on the board acts.
 const boardState=async()=>JSON.stringify([(await getBoardSnapshot(config,'slides')).revision,await page.locator('.workspace-card').count(),await page.locator('[data-decoration]').count()]);
 const typed=async(text,from)=>{const was=await boardState();await page.keyboard.type(text,{delay:25});assert.equal(await query.inputValue(),text,`${from}: the first character on`);assert.equal(await state(),'held',from);await page.waitForTimeout(250);assert.equal(await boardState(),was,`${from}: the board is unchanged`);await page.keyboard.press('Escape');await page.keyboard.press('Escape');await closed();await page.mouse.move(900,600);};
 const cardBody=()=>page.locator('.workspace-card').filter({hasText:'Cycle notes'}).locator('[data-placement-select]');
 for(const text of ['inspector','design note','Text? +1']){await page.locator('#viewport').focus();await peek();await typed(text,'Canvas');}
 await cardBody().click();await page.mouse.move(900,600);await peek();const picked=await page.locator('.workspace-card.selected').count();assert.equal(picked,1);
 // Keys that are not text do nothing to the selected card; Space first is ignored; chords still reach the board.
 const spot=()=>page.locator('.workspace-card.selected').evaluate(el=>[el.style.left,el.style.top].join());const wasAt=await spot(),wasState=await boardState(),view0=await page.locator('#world').getAttribute('style');
 for(const key of ['ArrowRight','Shift+ArrowDown','Delete','Backspace','Enter',' '])await page.keyboard.press(key);await page.waitForTimeout(300);
 assert.equal(await spot(),wasAt);assert.equal(await boardState(),wasState);assert.equal(await page.locator('#world').getAttribute('style'),view0);assert.equal(await page.locator('#reader-dialog[open]').count(),0);assert.equal(await query.inputValue(),'');assert.equal(await state(),'peek');
 await page.keyboard.press('ControlOrMeta+a');assert.equal(await page.locator('.workspace-card.selected').count(),3,'a chord keeps its meaning');assert.equal(await state(),'peek');await typed('notes','cards selected');assert.equal(await page.locator('.workspace-card.selected').count(),3);
 await page.keyboard.press('Escape');await page.locator('#board-info-toggle').click();await page.locator('[data-mode=grid]').click();await page.keyboard.press('Escape');await page.evaluate(()=>document.activeElement?.blur());await page.mouse.move(900,600);await peek();await typed('design note','Grid');
 await page.locator('#board-info-toggle').click();await page.locator('[data-mode=canvas]').click();await page.keyboard.press('Escape');
 await page.locator('.workspace-card').filter({hasText:'Cycle team diagram'}).locator('[data-open]').first().click();await page.locator('#reader-dialog[open]').waitFor();await page.waitForTimeout(300);const readerURL=page.url();
 await page.mouse.move(700,500);await page.mouse.move(...await icon(page.locator('#reader-navigator')));await page.waitForFunction(()=>document.getElementById('project-navigator').dataset.state==='peek');await page.keyboard.press('ArrowRight');assert.equal(page.url(),readerURL,'an arrow does not step the opened Tinka');await typed('fit notes','opened Tinka');assert.equal(await page.locator('#reader-dialog[open]').count(),1);
 // A note in the opened Tinka keeps its typing.
 await page.locator('#reader-notes-toggle,#notes-toggle').first().click();await page.locator('#reader-note').focus();await page.mouse.move(700,500);await page.mouse.move(...await icon(page.locator('#reader-navigator')));await page.waitForFunction(()=>document.getElementById('project-navigator').dataset.state==='peek');
 assert.equal(await focused(),'reader-note');await page.keyboard.press('Shift');await page.keyboard.press('ArrowLeft');assert.equal(await query.inputValue(),'');await page.keyboard.press('Escape');await closed();assert.equal(await focused(),'reader-note');await page.locator('#close-reader').click();
 // Clicking into the opened page itself changes nothing about that.
 await page.locator('.workspace-card').filter({hasText:'Cycle notes'}).locator('[data-open]').first().click();await page.locator('#reader-dialog[open]').waitFor();await page.waitForTimeout(700);await page.locator('#active-reader').click({position:{x:200,y:160}});await page.waitForTimeout(200);assert.equal(await page.evaluate(()=>document.activeElement.tagName),'IFRAME');
 await page.mouse.move(700,500);await page.mouse.move(...await icon(page.locator('#reader-navigator')));await page.waitForFunction(()=>document.getElementById('project-navigator').dataset.state==='peek');await typed('inspector','inside the opened page');await page.locator('#close-reader').click();
 // Clicking while it shows keeps it and goes to search; clicking again closes it and it stays closed under the pointer.
 await page.mouse.move(900,600);await peek();await page.mouse.down();await page.mouse.up();assert.equal(await state(),'held');assert.equal(await focused(),'navigator-query');
 await page.mouse.move(1000,600,{steps:3});await page.waitForTimeout(450);assert.equal(await panel.isVisible(),true,'held');
 await page.mouse.move(...await icon());await page.mouse.down();await page.mouse.up();await closed();await page.waitForTimeout(350);assert.equal(await panel.isVisible(),false,'does not reopen under the pointer');
 await page.mouse.move(900,600);await peek();await page.mouse.move(900,600);await closed();
 // Keyboard: Control/Command-K and / open it in search, arrows walk the rows, Escape clears and then closes and gives focus back.
 await page.locator('#viewport').focus();await page.keyboard.press('/');await page.locator('.navigator-row').first().waitFor();assert.equal(await focused(),'navigator-query');
 await page.keyboard.press('ArrowDown');assert.equal(await page.evaluate(()=>document.activeElement.hasAttribute('data-nav-row')),true);await page.keyboard.press('ArrowUp');assert.equal(await focused(),'navigator-query');
 await page.keyboard.type('zz-no-such-thing');await page.locator('.navigator-none').waitFor();await page.keyboard.press('Escape');assert.equal(await query.inputValue(),'');assert.equal(await panel.isVisible(),true);
 await page.keyboard.press('Escape');await closed();assert.equal(await focused(),'viewport');
 await toggle.focus();await page.waitForTimeout(300);assert.equal(await panel.isVisible(),false,'tabbing to the icon does not open it');await page.keyboard.press('Enter');await page.locator('#project-navigator').waitFor();assert.equal(await focused(),'navigator-query');
 await page.locator('#viewport').dispatchEvent('pointerdown');await closed();
 await page.keyboard.press('Control+k');await page.locator('#project-navigator').waitFor();assert.equal(await focused(),'navigator-query');await page.keyboard.press('Escape');await closed();

 // This board: newest first, a row outlines its card, and the board's selection lights its row.
 await peek();await view('here').click();const rows=page.locator('[data-nav-list=here] .navigator-row');await rows.first().waitFor();assert.deepEqual(await titles(),['Cycle notes','Cycle team diagram','Director pattern — slide 07']);
 await rows.first().hover();assert.equal(await page.locator('.workspace-card.is-pointed').count(),1);assert.match(await page.locator('.workspace-card.is-pointed').textContent(),/Cycle notes/);
 await page.evaluate(id=>document.dispatchEvent(new CustomEvent('tinka:selection',{detail:{boardId:'slides',placementIds:[id]}})),(await getBoardSnapshot(config,'slides')).placements[1].id);assert.equal(await page.locator('.navigator-row.is-selected').count(),1);
 // Every board by name, with the current one marked where you came in, and dates.
 await go('slides','?from=research');await peek();await view('tree').click();await page.locator('.navigator-tree').waitFor();
 assert.deepEqual(await page.locator('.navigator-tree > li .navigator-name').allTextContents(),['Inside the Cell','Production desk','Research and references','Presentation slides']);assert.equal(await page.locator('.navigator-tree [aria-current=page][data-nav-board=slides]').count(),1);assert.equal(await page.locator('.navigator-tree time').count(),4);
 await page.locator('[data-nav-expand=production]').click();assert.equal(await page.locator('.navigator-tree a[data-nav-board=slides]').count(),2);assert.equal(await page.locator('.navigator-tree [aria-current=page]').count(),1,'marked once');
 await page.screenshot({path:path.join(evidence,'panel-boards-wide.png')});await page.mouse.move(1000,700);await closed();

 // Search: any word order, name first, then what is only mentioned; the filters carry counts.
 await go('research');await page.keyboard.press('Control+k');await find('cycle');assert.deepEqual((await titles()).sort(),['Cycle notes','Cycle team diagram','Director pattern — slide 07']);assert.equal((await titles()).at(-1),'Director pattern — slide 07');
 assert.equal(await page.locator('.navigator-heading-line:visible').textContent(),'Not in the name, but mentioned here');assert.match(await page.locator('.navigator-line.is-wrap').textContent(),/temporary cycle team/);
 assert.deepEqual(await page.locator('.navigator-views button').allTextContents(),['All3','Boards0','Tinkas3','This board0']);
 await find('team cycle');assert.ok((await titles()).includes('Cycle team diagram'));await find('nov 19 cycle zebra');assert.deepEqual(await page.locator('[data-nav-try]').allTextContents(),['cycle · 3'],'one useful word, never a date in pieces');
 await page.locator('[data-nav-try]').click();await page.locator('.navigator-row:visible').first().waitFor();assert.equal(await query.inputValue(),'cycle');await find('nothing-at-all');await page.locator('[data-nav-clear]').click();await page.locator('[data-nav-list=recent] .navigator-row').first().waitFor();
 // A pick on another board lands on a framed, ringed, focused card; the date is in its name.
 await page.keyboard.press('Escape');await page.keyboard.press('Escape');await closed();const place=()=>page.locator('#world').evaluate(el=>{const b=el.getBoundingClientRect();return [el.style.transform,Math.round(b.left),Math.round(b.top)].join();}),rested=await place();await page.mouse.move(900,600);await page.mouse.wheel(70,110);await page.waitForTimeout(500);const leftAt=await place();assert.notEqual(leftAt,rested);await page.keyboard.press('Control+k');
 await find('slide 07');await page.locator('.navigator-go:visible').first().click();await page.waitForURL(/slides\/\?reveal=/);await page.locator('.navigator-revealed').waitFor();
 const landed=await page.evaluate(()=>({card:document.activeElement.closest('[data-placement]')?.dataset.placement,name:document.activeElement.getAttribute('aria-label')||''}));assert.equal(landed.card,target.placementIds[0]);assert.match(landed.name,/slide 07.*changed .*\d{4}/);
 const seen=await page.locator('.navigator-revealed').boundingBox();assert.ok(seen.x>=0&&seen.x+seen.width<=1441&&seen.y>=50&&seen.y+seen.height<=961,JSON.stringify(seen));await page.screenshot({path:path.join(evidence,'panel-landed.png')});await page.waitForTimeout(3400);assert.equal(await page.locator('.navigator-revealed').count(),0,'the ring goes');
 // Back returns to the view the board was left in.
 await page.goBack();await page.locator('#board-title').filter({hasText:'Research'}).waitFor();await page.locator('.workspace-card').first().waitFor();await page.waitForTimeout(400);assert.equal(await place(),leftAt,'Back restores the view');
 // Recent: one row per board; picking it frames the whole run, focuses the newest and selects nothing.
 await go('project');await peek();await page.locator('.navigator-go[data-nav-board=slides]:not([data-nav-place])').first().click();await page.waitForFunction(()=>document.querySelectorAll('.navigator-revealed').length===3);
 const newest=(await getBoardSnapshot(config,'slides')).placements.find(p=>p.x===400).id;assert.equal(await focused(),newest);assert.equal(await page.locator('.workspace-card.selected').count(),0);
 for(const b of await page.locator('.navigator-revealed').evaluateAll(list=>list.map(el=>el.getBoundingClientRect().toJSON())))assert.ok(b.left>=0&&b.right<=1440&&b.top>=50&&b.bottom<=960,'the whole run is in view');
 // On the same board nothing loads again; text drawn on a board is found and shown.
 await page.waitForTimeout(300);await page.evaluate(()=>{window.samePage=true;});await page.keyboard.press('Control+k');await find('cycle notes');await page.keyboard.press('Enter');await page.locator('.navigator-revealed').filter({hasText:'Cycle notes'}).waitFor();assert.equal(await page.evaluate(()=>window.samePage),true);await closed();assert.equal(await focused(),newest);
 await page.keyboard.press('Control+k');await find('studio lighting');assert.match(await page.locator('.navigator-line.is-wrap').textContent(),/Text on the board: Lighting checklist/);await page.locator('.navigator-go:visible').first().click();await page.waitForURL(/production/);await page.waitForFunction(()=>{const b=document.querySelector('[data-decoration=drawn-words]')?.getBoundingClientRect();return b&&b.left>=0&&b.right<=innerWidth&&b.bottom<=innerHeight;});
 // "This board" dims what does not match and hides or moves nothing.
 await go('slides');const placed=()=>page.locator('.workspace-card').evaluateAll(list=>list.map(el=>[el.dataset.placement,el.style.left,el.style.top,el.offsetWidth>0]));const wasPlaced=await placed();
 await peek();await view('here').click();await query.click();await find('diagram');assert.equal(await filter('here').getAttribute('aria-pressed'),'true','typing from This board searches it');
 await page.waitForFunction(()=>document.querySelector('#world').classList.contains('is-dimming'));assert.deepEqual(await page.locator('.workspace-card').evaluateAll(list=>list.map(el=>Number(getComputedStyle(el).opacity)).sort()),[.22,.22,1]);assert.deepEqual(await placed(),wasPlaced);
 await page.screenshot({path:path.join(evidence,'panel-dims-board.png')});await page.keyboard.press('Escape');assert.equal(await page.locator('#world.is-dimming').count(),0);await page.keyboard.press('Escape');await closed();
 // The pin docks it; it keeps its place across a reload; unpinned, leaving closes it again.
 await peek();await page.locator('[data-nav-pin]').click();await page.locator('#project-navigator.is-docked').waitFor();assert.equal(await page.evaluate(()=>parseFloat(getComputedStyle(document.querySelector('main')).marginLeft)),400);
 await page.mouse.move(1000,600);await page.waitForTimeout(450);assert.equal(await panel.isVisible(),true);await view('tree').click();await page.reload();await page.locator('#project-navigator.is-docked .navigator-tree').waitFor();
 await view('here').click();await page.locator('[data-nav-list=here] a').filter({hasText:'Cycle notes'}).click();await page.locator('.navigator-revealed').filter({hasText:'Cycle notes'}).waitFor();assert.equal(await panel.isVisible(),true,'a pick leaves a docked panel open');
 // Selecting a real card lights its row; clearing the selection puts it out.
 const litRows=()=>page.locator('[data-nav-list=here] .navigator-row.is-selected .navigator-go').evaluateAll(list=>list.map(el=>el.firstChild.textContent));await page.waitForTimeout(400);await page.locator('#viewport').focus();await page.keyboard.press('Escape');assert.deepEqual(await litRows(),[]);
 await cardBody().click();await page.waitForFunction(()=>document.querySelector('[data-nav-list=here] .navigator-row.is-selected'),null,{timeout:3000});assert.deepEqual(await litRows(),['Cycle notes']);assert.equal(await page.locator('.workspace-card.selected').count(),1);
 await page.locator('#viewport').focus();await page.keyboard.press('Escape');await page.waitForFunction(()=>!document.querySelector('.navigator-row.is-selected'),null,{timeout:3000});
 await page.locator('[data-nav-pin]').click();assert.equal(await page.evaluate(()=>document.body.classList.contains('navigator-docked')),false);await page.mouse.move(1000,600,{steps:3});await closed();assert.equal(await page.evaluate(id=>localStorage.getItem(`tinka/${id}/navigator-docked`),config.workspaceId),null);
 // Web Tinkas show in a sandboxed frame that loads only in view and stays for the next opening.
 let frames=0;page.on('request',request=>{if(request.url().includes('/cover.html'))frames++;});await peek();await view('here').click();await page.locator('.navigator-pic iframe[data-cover-ready]').first().waitFor();assert.equal(await page.locator('.navigator-pic iframe').first().getAttribute('sandbox'),'allow-scripts');const loaded=frames;await page.mouse.move(1000,600);await closed();
 await peek();await view('here').click();await page.waitForTimeout(500);assert.equal(frames,loaded,'reopening loads no frame again');await page.mouse.move(1000,600);await closed();
 // The same panel lives inside an opened Tinka.
 await page.locator('.workspace-card').filter({hasText:'Cycle team diagram'}).locator('[data-open]').first().click();await page.locator('#reader-dialog[open]').waitFor();await page.mouse.move(700,500);await page.mouse.move(...await icon(page.locator('#reader-navigator')));await page.waitForFunction(()=>document.getElementById('project-navigator').dataset.state==='peek');assert.equal(await page.locator('#reader-dialog #project-navigator').count(),1);
 await page.keyboard.press('Escape');await closed();assert.equal(await page.locator('#reader-dialog[open]').count(),1,'Escape closes the panel first');await page.locator('#close-reader').click();
 // Home: the find button, / and Command-K all open the same search; there is no This board.
 await page.goto(base+'/');await page.locator('.board-card').first().waitFor();await page.mouse.move(900,600);await page.evaluate(()=>document.activeElement?.blur());await peek();await page.keyboard.press(' ');assert.equal(await state(),'peek','Space first is ignored');await page.keyboard.type('design note',{delay:25});assert.equal(await query.inputValue(),'design note');assert.equal(await state(),'held');await page.keyboard.press('Escape');await page.keyboard.press('Escape');await closed();await page.mouse.move(900,600);
 await page.locator('#home-find').click();await page.locator('.navigator-row').first().waitFor();assert.equal(await focused(),'navigator-query');assert.deepEqual(await page.locator('.navigator-views button').allTextContents(),['Recent','All boards']);await page.keyboard.press('Escape');await closed();
 await page.evaluate(()=>document.activeElement.blur());await page.keyboard.press('/');await page.locator('#project-navigator').waitFor();await find('cycle notes');await page.keyboard.press('Enter');await page.waitForURL(/slides\/\?reveal=/);await page.locator('.navigator-revealed').waitFor();
 // Touch: a tap opens it without the keyboard, there is no pin, a tap outside closes it.
 const phone=await browser.newContext({viewport:{width:390,height:844},hasTouch:true,isMobile:true}),touch=await phone.newPage();touch.on('pageerror',error=>errors.push(error.message));await touch.goto(base+'/boards/slides/');await touch.locator('.workspace-card').first().waitFor();
 await touch.locator('#project-navigator-toggle').tap();await touch.locator('.navigator-row').first().waitFor();assert.notEqual(await touch.evaluate(()=>document.activeElement.id),'navigator-query');assert.equal(await touch.locator('[data-nav-pin]').isVisible(),false);assert.ok(await touch.locator('#project-navigator').evaluate(el=>el.scrollWidth<=el.clientWidth&&el.getBoundingClientRect().right<=390));
 await touch.screenshot({path:path.join(evidence,'panel-touch.png')});await touch.touchscreen.tap(200,30);await touch.waitForFunction(()=>document.getElementById('project-navigator').hidden);
 // At phone width a pick on another board still lands with its whole card in view.
 await touch.goto(base+'/boards/research/');await touch.locator('.workspace-card').first().waitFor();await touch.locator('#project-navigator-toggle').tap();await touch.locator('#navigator-query').tap();await touch.locator('#navigator-query').fill('cycle notes');await touch.locator('[data-nav-list=find] .navigator-go').filter({hasText:'Cycle notes'}).first().tap();
 await touch.waitForURL(/slides\/\?reveal=/);await touch.locator('.navigator-revealed').filter({hasText:'Cycle notes'}).waitFor();await touch.waitForTimeout(500);assert.equal(await touch.evaluate(()=>{const b=document.querySelector('.navigator-revealed').getBoundingClientRect(),v=document.getElementById('viewport').getBoundingClientRect();return b.left>=v.left-1&&b.right<=v.right+1&&b.top>=v.top-1&&b.bottom<=v.bottom+1;}),true,'the card is in view on a phone');
 await touch.screenshot({path:path.join(evidence,'panel-landed-phone.png')});await phone.close();
 const after=await Promise.all([top,child,deep,other].map(b=>getBoardSnapshot(config,b.boardId)));assert.deepEqual(after,before);assert.deepEqual(writes,[],'looking writes nothing');assert.deepEqual(errors,[]);
 console.log(JSON.stringify({passed:true,evidence,checks:['hover delay','sweep past','focus kept','leaving','diagonal and edge','run and view do not hold','button held and drag','click keeps, click closes','keyboard','this board','all boards','search and filters','landing framed and focused','run framed','drawn text','dims, never hides','pin and reload','frames kept','opened Tinka','Home','touch','no writes']}));
}finally{await browser?.close();if(server)await closeAppServer(server);await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});}
