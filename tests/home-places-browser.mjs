// Headless checks of "Where you were" on Home and in the panel: what is shown, that the counts
// are true, and that everything can be taken back. External temporary fixtures only.
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {main} from '../cli.mjs';
import {loadConfig} from '../lib/config.mjs';
import {applyOperation,getBoardSnapshot} from '../lib/workspace.mjs';
import {listen,closeAppServer} from '../server.mjs';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE?pathToFileURL(process.env.PLAYWRIGHT_MODULE).href:'playwright');
// It is about noon here whenever this runs, so "2 hours ago" is never yesterday.
{const ahead=12-new Date().getUTCHours();process.env.TZ=`Etc/GMT${ahead>0?'-':'+'}${Math.abs(ahead)}`;}
const root=await mkdtemp(path.join(os.tmpdir(),'tinka-home-places-'));
const evidence=process.env.TINKA_EVIDENCE_DIR||await mkdtemp(path.join(os.tmpdir(),'tinka-home-places-evidence-'));await mkdir(evidence,{recursive:true});
let server,browser;const errors=[];
try{
 const file=path.join(root,'config.json');await main(['init','--config',file,'--boards',path.join(root,'boards'),'--label','Glade study']);const config=await loadConfig(file);
 const op=async(type,fields)=>(await applyOperation(config,{type,...fields})).result;
 const add=async(boardId,title,x,y,createdAt='2026-11-01T09:00:00.000Z')=>(await op('createItem',{boardId,item:{title,createdAt,content:{kind:'note',text:`${title}. A few words to read.`}},placement:{x,y,width:320,height:240}})).placementIds[0];
 const names=['Glade','River','Ferns','Moss','Stones','Birch'],ids={};
 for(const name of names){await op('createBoard',{id:name.toLowerCase(),title:name});for(let i=0;i<6;i++)(ids[name.toLowerCase()]??=[]).push(await add(name.toLowerCase(),`${name} ${i}`,(i%3)*420,Math.floor(i/3)*900));}
 const agent={id:'design-agent',label:'Design agent',kind:'agent'};
 const ask=async(boardId,text)=>{const {threadId}=await op('addComment',{boardId,author:agent,body:text,anchor:{kind:'point',x:40,y:40}});await op('setCommentStatus',{threadId,actor:agent,status:'question'});return threadId;};
 const green=await ask('moss','Which green?'),path2=await ask('moss','Keep the path?');await ask('river','Wider?');
 server=await listen(config,{port:0});const base=`http://127.0.0.1:${server.address().port}`;
 browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_EXECUTABLE?{executablePath:process.env.CHROMIUM_EXECUTABLE}:{})});
 const context=await browser.newContext({viewport:{width:1440,height:900},colorScheme:'light',reducedMotion:'reduce'}),page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
 const once=async()=>{await page.goto(base+'/');await page.locator('#board-grid :is(.board-card,.empty-card,.home-none)').first().waitFor();};
 // What stands above the boards may come a moment later. This fixture always has a question waiting there.
 const home=async()=>{await once();await page.locator('#home-places:not([hidden]),#home-waiting:not([hidden])').first().waitFor();};
 const said=selector=>page.locator(selector).allInnerTexts().then(list=>list.map(text=>text.replace(/\s+/g,' ').trim()));
 const large=name=>page.locator(`.place-card[data-home-board="${name}"]`),any=name=>page.locator(`main [data-home-board="${name}"]`);
 // A board really read `hours` ago, with this thing in the middle of the window.
 const read=(board,hours,near=ids[board][4],more={})=>page.evaluate(([board,hours,near,more])=>fetch('/api/config').then(r=>r.json()).then(({workspaceId})=>{const at=Date.now()-hours*36e5;localStorage.setItem(`tinka/${workspaceId}/${board}/place`,JSON.stringify({at,read:at,zoom:1,x:580,y:1020,w:1440,h:848,near:{id:near,dx:160,dy:120},...more}));}),[board,hours,near,more]);
 const more=async(name,entry)=>{await any(name).hover();await any(name).locator('.home-select-dot').click();await page.locator('[data-home-action=more]').click();await page.getByRole('menuitem',{name:entry}).click();};
 const undo=async words=>{const toast=page.locator('#workspace-toast');await toast.getByRole('button',{name:'Undo'}).waitFor();assert.match(await toast.innerText(),words);await toast.getByRole('button',{name:'Undo'}).click();};

 // Nothing read yet: just the boards, and what waits for you.
 await home();assert.equal(await page.locator('#home-places').isVisible(),false);assert.deepEqual(await said('.shelf h1'),['Boards']);assert.equal(await page.locator('#board-grid .board-card').count(),6);
 assert.deepEqual((await said('.place-waiting')).sort(),['1 question for you on River Go to the first','2 questions for you on Moss Go to the first']);
 assert.equal(await page.locator('[data-favorites]').isVisible(),false,'No favorites, no button');
 // One board, then two: the page is whole each time, and each board stands on it once.
 await read('glade',2);await home();assert.equal(await page.locator('.place-card').count(),1);assert.deepEqual(await said('.shelf h1'),['Other boards']);assert.equal(await page.locator('main .board-card').count(),6);
 const wide=await large('glade').boundingBox(),shelf=await page.locator('#board-grid').boundingBox();assert.ok(Math.abs(wide.width-shelf.width)<2,'One board takes the whole width');
 await read('river',30);await home();assert.equal(await page.locator('.place-card').count(),2);const [a,b]=[await large('glade').boundingBox(),await large('river').boundingBox()];assert.ok(Math.abs(a.width-b.width)<2&&Math.abs(a.height-b.height)<2,'Two boards are equals');
 // Three. New since is what was added after you left; a glance, a damaged note and a board that is gone say nothing.
 await read('ferns',50);await read('stones',0,ids.stones[4],{read:null});await read('gone',0,'nothing');await page.evaluate(()=>{const key=Object.keys(localStorage).find(key=>key.endsWith('/glade/place'));localStorage.setItem(key.replace('glade','birch'),'{"at":1,');});
 const now=Date.now();await add('glade','Later one',2000,0,new Date(now-36e5).toISOString());await add('glade','Later two',2400,0,new Date(now-18e5).toISOString());await add('glade','Before',2800,0,new Date(now-3*36e5).toISOString());
 await home();assert.deepEqual(await page.locator('.place-card').evaluateAll(cards=>cards.map(card=>card.dataset.homeBoard)),['glade','river','ferns']);
 assert.deepEqual(await said('.place-at'),['At Glade 4, 2 hours ago',...(await said('.place-at')).slice(1)]);assert.match((await said('.place-at'))[1],/^At River 4 Yesterday/);
 assert.deepEqual(await said('.place-marks'),['2 new since','1 question for you','']);assert.deepEqual(await said('.place-waiting'),['2 questions for you on Moss Go to the first']);
 assert.equal(await page.locator('main .board-card').count(),6,'Each board once');assert.equal(await page.locator('#board-count').innerText(),'3');
 assert.ok(await large('glade').locator('.place-tile b').filter({hasText:'Glade 4'}).count(),'The cover shows the place');
 await page.screenshot({path:path.join(evidence,'home-places.png')});
 // What it shows is what opens, with the new things a press away.
 await large('glade').locator('.place-go').click();await page.locator(`[data-placement="${ids.glade[4]}"]`).waitFor();await page.waitForTimeout(200);
 const off=await page.locator(`[data-placement="${ids.glade[4]}"]`).evaluate(el=>{const r=el.getBoundingClientRect(),v=document.getElementById('viewport').getBoundingClientRect();return Math.hypot(r.left+r.width/2-v.left-v.width/2,r.top+r.height/2-v.top-v.height/2);});assert.ok(off<3,`Opens at the place (${off})`);
 await home();await page.locator('[data-place-new=glade]').click();await page.waitForURL(/reveal=/);await page.locator('.workspace-card').first().waitFor();
 await home();await page.locator('.place-waiting').click();await page.waitForURL(/\/boards\/moss\/#comments\//);
 // Opened things: on the card, and all of them in the panel by day.
 await page.evaluate(([key])=>fetch('/api/config').then(r=>r.json()).then(({workspaceId})=>localStorage.setItem(`tinka/${workspaceId}/recent-tinkas`,JSON.stringify([{board:'glade',key:`items/${key[0]}`,at:Date.now()-1e6},{board:'river',key:`items/${key[1]}`,at:Date.now()-9e7},{board:'gone',key:'items/x',at:Date.now()}]))),[[ids.glade[2],ids.river[1]]]);
 await read('glade',2);await home();assert.deepEqual(await said('.place-opened a'),['Glade 2']);
 await page.locator('#home-opened').click();const rows=page.locator('#project-navigator .navigator-go').filter({visible:true});await rows.filter({hasText:'River 1'}).waitFor();assert.deepEqual((await rows.allInnerTexts()).map(text=>text.trim()),['Glade 2','River 1']);await page.keyboard.press('Escape');
 // Command-K, Enter: the board before this one, there and back.
 await page.goto(base+'/boards/ferns/');await page.locator('.workspace-card').first().waitFor();await read('ferns',0);
 await page.keyboard.press('Control+k');await page.keyboard.press('Enter');await page.waitForURL(/\/boards\/glade\//);await page.locator('.workspace-card').first().waitFor();await read('glade',0);
 await page.keyboard.press('Control+k');await page.keyboard.press('Enter');await page.waitForURL(/\/boards\/ferns\//);
 // Rename and archive where it stands, each with Undo.
 await home();await more('stones','Rename…');await page.keyboard.type('Pebbles');await page.keyboard.press('Enter');await undo(/^Renamed/);await any('stones').locator('h3').filter({hasText:/^Stones$/}).waitFor();await page.locator('#workspace-toast').filter({hasText:'The old name is back.'}).waitFor();
 await more('glade','Rename…');await page.keyboard.type('Nothing');await page.keyboard.press('Escape');assert.equal((await any('glade').locator('h3').innerText()).trim(),'Glade');
 await more('river','Archive everywhere');await page.getByRole('button',{name:'Archive everywhere'}).click();await undo(/^Board archived/);await large('river').waitFor();
 await page.goto(base+'/boards/moss/');await page.locator('.workspace-card').first().waitFor();await page.locator('#board-title').click();await page.keyboard.type('Lichen');await page.keyboard.press('Enter');await undo(/^Renamed/);await page.waitForFunction(()=>document.getElementById('board-title').textContent==='Moss');
 // Archiving and its Undo are about that board alone: work saved by somebody else does not stand in its way.
 const archived=async id=>{const board=await getBoardSnapshot(config,id);return !!board.items[board.ownerItemId].archivedAt;},toast=page.locator('#workspace-toast');
 const archive=async id=>{await home();await more(id,'Archive everywhere');await page.getByRole('button',{name:'Archive everywhere'}).click();await toast.filter({hasText:/rchived/}).waitFor();assert.equal(await archived(id),true);};
 let others=0;
 await page.route('**/api/operations',async route=>{if(route.request().postDataJSON()?.type==='archiveItem'&&others<2)await op('addComment',{boardId:'moss',author:agent,body:`Other work ${++others}`,anchor:{kind:'point',x:1,y:1}});await route.continue();});
 await archive('river');assert.equal(others,2);others=0;
 await toast.getByRole('button',{name:'Undo'}).click();await toast.filter({hasText:'The board is back.'}).waitFor();assert.equal(others,2);assert.equal(await archived('river'),false);await page.unroute('**/api/operations');
 // When it cannot be saved at all, the button is still there.
 await archive('river');await page.route('**/api/operations',route=>route.abort());await toast.getByRole('button',{name:'Undo'}).click();await toast.filter({hasText:'That did not work yet.'}).waitFor({timeout:60000});await page.unroute('**/api/operations');
 await toast.getByRole('button',{name:'Undo'}).click();await toast.filter({hasText:'The board is back.'}).waitFor();assert.equal(await archived('river'),false);
 // A card in a box cannot be put back as it was, so Home says where the board is instead.
 const riverItem=(await getBoardSnapshot(config,'river')).ownerItemId,boxed=(await op('reference',{itemIds:[riverItem],targetBoardId:'birch'})).placementIds[0];
 await op('updateBoard',{boardId:'birch',patch:{decorations:[{id:'box',type:'region',x:2000,y:0,width:500,height:700,color:'palette:neutral',text:'Box',container:{layout:'vertical',padding:20,gap:16,children:[{placementId:boxed},{placementId:ids.birch[5]}]}}]}});
 await archive('river');assert.equal((await toast.innerText()).trim(),'Archived. It is under Archived boards.');await op('archiveItem',{itemIds:[riverItem],archived:false});
 // A refused name is not lost: the field keeps it, and Enter then uses it.
 await home();await more('stones','Rename…');await page.keyboard.type('Mine');await op('updateBoard',{boardId:'stones',patch:{title:'Theirs'}});await page.keyboard.press('Enter');
 await toast.filter({hasText:/Somebody just called it “Theirs”/}).waitFor();assert.equal(await page.locator('.rename-field').inputValue(),'Mine');assert.equal((await getBoardSnapshot(config,'stones')).title,'Theirs');
 await page.keyboard.press('Enter');await toast.filter({hasText:/^Renamed/}).waitFor();assert.equal((await getBoardSnapshot(config,'stones')).title,'Mine');
 // News that was already on its way does not take the field away, and shows once the name is saved.
 await home();await page.waitForTimeout(800);let held=0;await page.route('**/api/workspace?view=home',async route=>{held++;await new Promise(done=>setTimeout(done,1500));await route.continue();});
 await op('updateBoard',{boardId:'birch',patch:{title:'Silver birch'}});for(let n=0;n<100&&!held;n++)await page.waitForTimeout(50);assert.ok(held);
 await more('stones','Rename…');await page.keyboard.type('Typed');await page.waitForTimeout(2200);assert.equal(await page.locator('.rename-field').inputValue(),'Typed');await page.unroute('**/api/workspace?view=home');
 await page.keyboard.press('Enter');await toast.filter({hasText:/^Renamed/}).waitFor();await any('birch').locator('h3').filter({hasText:'Silver birch'}).waitFor();await any('stones').locator('h3').filter({hasText:'Typed'}).waitFor();
 // A name typed just before going to another board reaches the board and its card.
 const both=async id=>{const board=await getBoardSnapshot(config,id);return [board.title,board.items[board.ownerItemId].title];};
 for(const [name,go] of [['Clearing',()=>any('moss').locator('a').first().click()],['Meadow',async()=>{await page.keyboard.press('Enter');await page.evaluate(()=>{location.href='/boards/moss/';});}]]){await home();await more('glade','Rename…');await page.keyboard.type(name);await go();await page.waitForURL(/\/boards\/moss\//);for(let n=0;n<60&&(await both('glade')).join()!==[name,name].join();n++)await page.waitForTimeout(50);assert.deepEqual(await both('glade'),[name,name]);}
 // Half a name is never saved by itself: not by another app in front, not by leaving. It is in the field the next time.
 await home();await more('glade','Rename…');await page.keyboard.type('Hal');await page.evaluate(()=>{document.hasFocus=()=>false;document.activeElement.dispatchEvent(new FocusEvent('blur'));});await page.waitForTimeout(400);
 assert.equal(await page.locator('.rename-field').inputValue(),'Hal');assert.deepEqual(await both('glade'),['Meadow','Meadow']);await page.keyboard.type('f');
 await page.goto(base+'/boards/moss/');await page.waitForTimeout(500);assert.deepEqual(await both('glade'),['Meadow','Meadow']);
 await home();await more('glade','Rename…');assert.equal(await page.locator('.rename-field').inputValue(),'Half');await toast.filter({hasText:/You had begun this name/}).waitFor();await page.keyboard.press('Escape');assert.equal((await any('glade').locator('h3').innerText()).trim(),'Meadow');
 await more('glade','Rename…');assert.equal(await page.locator('.rename-field').inputValue(),'Meadow','Escape drops it');await page.keyboard.press('Escape');
 await more('glade','Rename…');await page.goto(base+'/boards/moss/');assert.equal(await page.evaluate(()=>Object.keys(localStorage).filter(key=>key.includes('/typed/names/')).length),0,'A name nobody changed is not kept');
 // Refused on the way to another board: you stay, with your words; the next press goes there.
 await home();await more('glade','Rename…');await page.keyboard.type('Mine too');await op('updateBoard',{boardId:'glade',patch:{title:'Agent name'}});await any('moss').locator('a').first().click();
 await toast.filter({hasText:/Somebody just called it “Agent name”/}).waitFor();assert.equal(await page.locator('.rename-field').inputValue(),'Mine too');assert.deepEqual(await both('glade'),['Agent name','Meadow']);
 await any('moss').locator('a').first().click();await page.waitForURL(/\/boards\/moss\//);assert.deepEqual(await both('glade'),['Agent name','Meadow']);
 // An answered question waits no longer; one asked by status alone under your own words does.
 const you={id:'you',label:'You',kind:'human'},question=async(body,first)=>{const {threadId}=await op('addComment',{boardId:'stones',author:first,body,anchor:{kind:'point',x:1,y:1}});await op('setCommentStatus',{threadId,actor:agent,status:'question'});return threadId;};
 const waits=async()=>{await home();return (await said('.place-waiting')).filter(text=>/on Mine|on Typed/.test(text)).map(text=>text.slice(0,1));};
 const answered=await question('Which stone?',agent);assert.deepEqual(await waits(),['1']);
 await op('replyComment',{threadId:answered,author:you,body:'The flat one.'});assert.deepEqual(await waits(),[]);
 await op('replyComment',{threadId:answered,author:agent,body:'This one?'});assert.deepEqual(await waits(),['1']);
 await op('replyComment',{threadId:answered,author:you,body:'Yes.'});const asked=(await op('addComment',{boardId:'stones',author:you,body:'Move it?',anchor:{kind:'point',x:9,y:9}})).threadId;await op('replyComment',{threadId:asked,author:you,body:'To the left.'});
 await page.waitForTimeout(5);await op('setCommentStatus',{threadId:asked,actor:agent,status:'question'});assert.deepEqual(await waits(),['1']);
 // On a board a press on empty canvas saves too, and so does dragging it.
 const canvas=await (async()=>{await page.goto(base+'/boards/moss/');await page.locator('.workspace-card').first().waitFor();return page.evaluate(()=>{for(let y=innerHeight-120;y>80;y-=20)for(let x=60;x<innerWidth-60;x+=20)if(document.elementFromPoint(x,y)?.matches('#viewport,#world'))return [x,y];});})();assert.ok(canvas);
 for(const [name,drag] of [['Pressed',0],['Dragged',40]]){await page.locator('#board-title').click();await page.keyboard.type(name);await page.mouse.move(...canvas);await page.mouse.down();if(drag)await page.mouse.move(canvas[0]+drag,canvas[1]-drag,{steps:4});await page.mouse.up();
  await toast.filter({hasText:/^Renamed/}).waitFor();await page.waitForFunction(name=>document.getElementById('board-title').textContent===name,name);assert.deepEqual(await both('moss'),[name,name]);await page.evaluate(()=>{document.getElementById('workspace-toast').textContent='';});}
 // Renamed again before the page has read the card's new name: the card follows all the same.
 {const card=(await getBoardSnapshot(config,'moss')).ownerItemId,name=text=>page.locator('#board-title').click().then(()=>page.keyboard.type(text)).then(()=>page.keyboard.press('Enter'));
  const again=async text=>{await page.evaluate(()=>{const el=document.getElementById('workspace-toast');if(el)el.textContent='';});await name(text);await toast.filter({hasText:/^Renamed/}).waitFor();return toast.innerText();};
  // The board as it is between the two saves: its own name is new, its card's is not.
  let old='',whole=false;const between=async(first,run)=>{old=first;let seen=0;const late=async route=>{const answer=await route.fetch(),data=await answer.json();data.items[card].title=old;if(whole)data.title=old;seen++;await route.fulfill({response:answer,json:data}).catch(()=>{});};
   const url=/\/api\/boards\/moss$/;await page.route(url,late);await run(()=>seen);await page.unroute(url,late);};
  await op('updateBoard',{boardId:'moss',patch:{title:'Fern'}});await op('updateItem',{itemId:card,patch:{title:'Fern'}});
  const open=async()=>{await page.goto(base+'/boards/moss/');await page.waitForFunction(()=>document.getElementById('board-title').textContent==='Fern');};
  await open();await between('Fern',async seen=>{await again('Fren');for(let n=0;n<100&&!seen();n++)await page.waitForTimeout(50);assert.ok(seen());await page.waitForTimeout(300);await again('Ferns');old='Fren';await page.waitForTimeout(500);await again('Ferns two');});
  assert.deepEqual(await both('moss'),['Ferns two','Ferns two'],'The card follows a second and a third rename');
  // Or the page still has both old names: it goes on from the name given last, and back to the first one too.
  await op('updateBoard',{boardId:'moss',patch:{title:'Fern'}});await op('updateItem',{itemId:card,patch:{title:'Fern'}});
  await open();whole=true;await between('Fern',async seen=>{await again('Fren');for(let n=0;n<100&&!seen();n++)await page.waitForTimeout(50);await page.waitForTimeout(300);await page.locator('#board-title').click();assert.equal(await page.locator('.rename-field').inputValue(),'Fren');await page.keyboard.press('Escape');await again('Fern');});whole=false;
  assert.deepEqual(await both('moss'),['Fern','Fern']);
  // Somebody else gave the card a name in between: it stays, and Tinka says which.
  await op('updateBoard',{boardId:'moss',patch:{title:'Fern'}});await op('updateItem',{itemId:card,patch:{title:'Fern'}});
  await open();await between('Fern',async seen=>{await again('Fren');for(let n=0;n<100&&!seen();n++)await page.waitForTimeout(50);await page.waitForTimeout(300);await op('updateItem',{itemId:card,patch:{title:'Theirs'}});assert.match(await again('Ferns'),/Its card still says “Theirs”/);});
  assert.deepEqual(await both('moss'),['Ferns','Theirs']);
  // A card with a name of its own is left alone, without a word.
  await page.goto(base+'/boards/moss/');await page.waitForFunction(()=>document.getElementById('board-title').textContent==='Ferns');assert.match(await again('Mosses'),/^Renamed\.\s*Undo$/);assert.deepEqual(await both('moss'),['Mosses','Theirs']);
  // Pressed again while the name is being saved, however long that takes: the letters are the next name,
  // and never commands to the board.
  const things=async()=>{const now=await getBoardSnapshot(config,'moss');return [now.placements.length,(now.decorations||[]).length];},before=await things();
  const slow=async(ms,fail,run)=>{let first=true;const wait=async route=>{const failing=fail&&first;first=false;await new Promise(done=>setTimeout(done,ms));await (failing?route.fulfill({status:500,contentType:'application/json',body:JSON.stringify({error:'Not saved.'})}):route.continue()).catch(()=>{});};await page.route('**/api/operations',wait);await run();await page.unroute('**/api/operations',wait);};
  const field=page.locator('#board-title .rename-field'),pressAgain=async()=>{await page.waitForTimeout(100);await field.click();};
  const reads=async title=>{for(let n=0;n<200&&(await both('moss')).join()!==[title,title].join();n++)await page.waitForTimeout(100);await page.waitForTimeout(400);assert.deepEqual(await both('moss'),[title,title]);assert.deepEqual(await things(),before,'No letter reached the board');};
  for(const ms of [400,6000]){
   await op('updateItem',{itemId:card,patch:{title:(await both('moss'))[0]}});await page.goto(base+'/boards/moss/');await page.locator('.workspace-card').first().waitFor();
   await slow(ms,false,async()=>{await name(`Slow ${ms}`);await pressAgain();await page.keyboard.type(`Stone two ${ms}`);await page.keyboard.press('Enter');await reads(`Stone two ${ms}`);});
   assert.equal(await field.count(),0);assert.equal(await page.locator('#board-title').innerText(),`Stone two ${ms}`);
  }
  // Only pressed, not typed in: the field waits. Escape then keeps the saved name.
  await slow(400,false,async()=>{await name('Tuft');await pressAgain();await reads('Tuft');assert.equal(await field.inputValue(),'Tuft');await page.keyboard.press('Escape');});assert.equal(await field.count(),0);await reads('Tuft');
  // The first save fails: Tinka says so, and the new letters stay in the field. Enter saves them.
  await slow(1500,true,async()=>{await name('Lost one');await pressAgain();await page.keyboard.type('Sedge two');await page.locator('dialog[open]').filter({hasText:'Change not saved'}).waitFor();assert.equal(await field.inputValue(),'Sedge two');await page.keyboard.press('Escape');await page.locator('dialog[open]').waitFor({state:'detached'});assert.deepEqual(await both('moss'),['Tuft','Tuft']);});
  await field.press('Enter');await reads('Sedge two');
  await op('updateItem',{itemId:card,patch:{title:'Moss'}});}
 await op('updateBoard',{boardId:'moss',patch:{title:'Moss'}});
 // Favorites come into sight with the first one.
 const birch=await page.evaluate(()=>fetch('/api/boards/birch').then(r=>r.json()).then(board=>board.ownerItemId));await op('review',{itemId:birch,patch:{star:true}});
 await home();assert.match(await page.locator('[data-favorites]').innerText(),/Favorites\s*1/);await page.locator('[data-favorites]').click();assert.deepEqual(await page.locator('#board-grid .board-card').evaluateAll(cards=>cards.map(card=>card.dataset.homeBoard)),['birch']);
 // From the first touch on Home nothing moves under the pointer: what is late, or new above, waits until Home is loaded again.
 const boxes=()=>page.locator('#board-grid [data-home-board]').evaluateAll(cards=>cards.map(card=>{const r=card.getBoundingClientRect();return [card.dataset.homeBoard,r.x,r.y,r.width,r.height];})),top=()=>page.locator('#board-grid').evaluate(el=>el.getBoundingClientRect().y);
 const forget=()=>page.evaluate(()=>{for(const key of Object.keys(localStorage))if(key.endsWith('/place')||key.endsWith('/recent-tinkas'))localStorage.removeItem(key);});
 const point=async()=>{const r=await page.locator('#board-grid [data-home-board]').nth(1).boundingBox();await page.mouse.move(r.x+r.width/2,Math.min(r.y+r.height/2,890));await page.waitForTimeout(400);};
 // Home asks for a card's pictures as soon as it knows the card.
 const known=()=>page.waitForResponse(r=>r.url().endsWith('/api/boards/glade/pictures')).then(async r=>{await r.finished();await page.waitForTimeout(1000);});
 await forget();await read('glade',2);await page.route('**/api/boards/glade?changes=0',async route=>{await new Promise(done=>setTimeout(done,8000));await route.continue().catch(()=>{});});
 for(const [how,touch] of [['the pointer moved',point],['the wheel turned',async()=>{await page.mouse.wheel(0,40);await page.waitForTimeout(400);}],['a key pressed',()=>page.keyboard.press('Shift')],['nobody touched Home',null]]){
  let here=false;const cards=known().then(()=>{here=true;});await once();await touch?.();const early=await boxes();assert.equal(early.length,6);assert.equal(here,false,'The answer is still on its way');await cards;
  if(touch){assert.deepEqual(await boxes(),early,`Late cards move nothing: ${how}`);assert.equal(await page.locator('.place-card,.place-waiting').count(),0,how);}
  else{await page.locator('.place-card').first().waitFor();assert.equal(await page.locator('.place-card').count(),1,'Late cards still come while nobody touches Home');assert.ok(await page.locator('.place-waiting').count());}
 }
 await page.unroute('**/api/boards/glade?changes=0');
 await home();assert.equal(await page.locator('.place-card').count(),1,'They are there the next time');
 // Home names three boards with questions at most, so one goes first.
 for(const threadId of [green,path2])await op('setCommentStatus',{threadId,actor:agent,status:'open'});await home();const asked2=await said('.place-waiting');await point();const still=await top();const looked=page.waitForResponse(r=>r.url().includes('/api/feedback?status=question'));await ask('ferns','Taller?');await (await looked).finished();await page.waitForTimeout(1500);
 assert.equal(await top(),still,'A new question moves nothing');assert.deepEqual(await said('.place-waiting'),asked2);await home();assert.equal((await said('.place-waiting')).length,asked2.length+1,'Its line is there the next time');
 // The same when another tab has been on a board meanwhile.
 await forget();await home();assert.equal(await page.locator('.place-card').count(),0);await point();const none=await top();const cards=known();
 const other=await context.newPage();await other.goto(base+'/api/config');await other.evaluate(([near])=>fetch('/api/config').then(r=>r.json()).then(({workspaceId})=>{const at=Date.now();localStorage.setItem(`tinka/${workspaceId}/glade/place`,JSON.stringify({at,read:at,zoom:1,x:580,y:1020,w:1440,h:848,near:{id:near,dx:160,dy:120}}));}),[ids.glade[4]]);
 await cards;await other.close();assert.equal(await top(),none,'A board read in another tab moves nothing');assert.equal(await page.locator('.place-card').count(),0);
 await home();assert.equal(await page.locator('.place-card').count(),1);
 // On a phone nothing sticks out.
 await page.setViewportSize({width:390,height:844});await home();assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await page.screenshot({path:path.join(evidence,'home-places-390.png'),fullPage:true});
 assert.deepEqual(errors,[]);console.log(JSON.stringify({passed:true,evidence}));
}catch(error){for(const page of browser?.contexts()[0]?.pages()||[])await page.screenshot({path:path.join(evidence,'failed.png')}).catch(()=>{});throw error;
}finally{await browser?.close();if(server)await closeAppServer(server);await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});}
