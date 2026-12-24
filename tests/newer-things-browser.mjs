// Undo beside an agent, and things a newer Tinka saved: a person sees them, can delete
// them on purpose, gets them back exactly, and is told before something hidden would go.
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {main} from '../cli.mjs';
import {loadConfig} from '../lib/config.mjs';
import {workspaceRoot} from '../lib/store.mjs';
import {applyOperation} from '../lib/workspace.mjs';
import {listen,closeAppServer} from '../server.mjs';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE?pathToFileURL(process.env.PLAYWRIGHT_MODULE).href:'playwright');
const root=await mkdtemp(path.join(os.tmpdir(),'tinka-newer-'));
let server,browser;
try{
  const file=path.join(root,'config.json');await main(['init','--config',file,'--boards',path.join(root,'boards'),'--label','Newer things']);
  const config=await loadConfig(file),op=async(type,fields)=>(await applyOperation(config,{type,boardId:'u',...fields})).result;
  await op('createBoard',{id:'u',title:'Newer'});
  const cards=[];for(const x of [0,420])cards.push((await op('createItem',{item:{title:`Card ${x}`},placement:{x,y:0,width:320,height:220}})).placementIds[0]);
  const onDisk=path.join(workspaceRoot(config),'boards/u.json'),disk=async()=>JSON.parse(await readFile(onDisk,'utf8'));
  const thing=(id,x,y,more)=>({id,type:'region',text:'',x,y,width:200,height:120,color:'#63724f',...more});
  const newer=[thing('kind',0,300,{type:'table',rows:[['a',1.5]]}),thing('shape',300,300,{shape:'hexagon',corners:6}),thing('layout',600,300,{container:{layout:'columns',children:[],names:['Now']}})];
  const board=await disk();
  board.decorations.push(...newer,thing('plain',600,500,{type:'text',text:'plain'}),thing('one',0,500,{type:'text',text:'one'}),thing('two',300,500,{type:'text',text:'two'}));
  const all=board.decorations.map(d=>structuredClone(d));
  board.groups=[{id:'team',placementIds:[],decorationIds:['one','two'],name:'Team'}];
  await writeFile(onDisk,JSON.stringify(board,null,2)+'\n');
  server=await listen(config,{port:0});
  browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_EXECUTABLE?{executablePath:process.env.CHROMIUM_EXECUTABLE}:{})});
  const page=await browser.newPage({viewport:{width:1244,height:900},reducedMotion:'reduce'}),errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/boards/u/`);await page.locator('.workspace-card').first().waitFor();
  const until=async(check,what)=>{for(let n=0;n<150;n++){if(await check())return;await page.waitForTimeout(100);}assert.fail(what);};
  // Paste comes back when a save is done; the board then takes the server's answer in.
  const settled=async()=>{await page.waitForFunction(()=>document.getElementById('workspace-paste')?.disabled===false);await page.waitForTimeout(500);};
  const item=id=>page.locator(`[data-decoration="${id}"]`);
  const choose=async(id,more)=>{const box=await item(id).boundingBox();await page.mouse.click(box.x+30,box.y+4);if(!more)await until(async()=>await item(id).evaluate(el=>el.classList.contains('selected')),`${id} can be chosen`);};
  const undo=async()=>{await page.evaluate(()=>document.activeElement?.blur());await page.keyboard.press('Meta+z');};
  const toast=text=>page.locator('#workspace-toast').filter({hasText:text}).waitFor();
  const back=async ids=>until(async()=>{const now=(await disk()).decorations;return ids.every(id=>JSON.stringify(now.find(d=>d.id===id))===JSON.stringify(all.find(d=>d.id===id)));},`${ids} came back exactly`);
  const gone=async ids=>until(async()=>!(await disk()).decorations.some(d=>ids.includes(d.id)),`${ids} deleted`);
  await settled();await page.keyboard.press('Shift+1');await page.waitForTimeout(500);

  for(const {id} of newer){await choose(id);await page.keyboard.press('Delete');await gone([id]);await settled();await undo();await back([id]);await settled();}
  // Several at once: newer ones only, one among ordinary ones, and one together with a card.
  // An agent adds something between deleting and undoing; it stays.
  const removed=async id=>!!(await disk()).placements.find(p=>p.id===id).removedAt;
  for(const [index,ids] of [['kind','shape','layout'],['plain','shape'],['kind','plain','card']].entries()){
    const drawn=ids.filter(id=>id!=='card'),withCard=drawn.length<ids.length;
    await page.keyboard.press('Escape');await choose(drawn[0]);
    await page.keyboard.down('Shift');for(const id of drawn.slice(1))await choose(id,true);
    if(withCard){const box=await page.locator(`[data-placement="${cards[0]}"]`).boundingBox();await page.mouse.click(box.x+box.width/2,box.y+14);}
    await page.keyboard.up('Shift');
    await until(async()=>await page.locator('[data-decoration].selected').count()===drawn.length,`${ids} are chosen`);
    await page.keyboard.press('Delete');
    await gone(drawn);if(withCard)assert.equal(await removed(cards[0]),true,'the card went too');
    await op('createDecoration',{decoration:{...thing(`agent-${index}`,900,300+index*150),type:'text',text:'agent'}});
    await settled();await undo();await back(drawn);if(withCard)await until(async()=>!await removed(cards[0]),'the card is back');await settled();
    assert.ok((await disk()).decorations.some(d=>d.id===`agent-${index}`),'what the agent added stays');
  }

  // The group has a name this version does not show: say so, and change nothing.
  const before=await readFile(onDisk,'utf8');
  for(const key of ['Meta+g','Delete']){
    await page.keyboard.press('Escape');await choose('one');await page.keyboard.press(key);
    const dialog=page.locator('dialog[open]').filter({hasText:'settings of a group from a newer Tinka'});await dialog.waitFor();
    await dialog.getByRole('button',{name:'Close dialog'}).click();await dialog.waitFor({state:'hidden'});await settled();
    assert.equal(await page.locator('[data-decoration].selected').count(),2,`${key}: both are still chosen`);
    assert.equal(await readFile(onDisk,'utf8'),before,`${key} changed nothing`);
  }

  // An agent moved the newer step's card: that undo steps aside, the next takes the older.
  await page.keyboard.press('Escape');
  const at=async id=>(await disk()).placements.find(p=>p.id===id).x,start=[await at(cards[0]),await at(cards[1])];
  for(const [index,id] of cards.entries()){await settled();const box=await page.locator(`[data-placement="${id}"]`).boundingBox(),x=box.x+box.width/2,y=box.y+14;
    await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+30,y-10,{steps:5});await page.mouse.move(x+60,y-20,{steps:5});await page.mouse.up();await until(async()=>await at(id)!==start[index],'the drag is saved');}
  await settled();await op('updatePlacement',{placementId:cards[1],patch:{x:900}});await settled();
  await undo();await toast(/^“Move item” was not undone, because it has been changed again since\. (⌘Z|Ctrl\+Z) again takes back the step before it\.$/);assert.equal(await at(cards[1]),900);
  await settled();await undo();await until(async()=>await at(cards[0])===start[0],'the older step is undone');
  assert.equal(await at(cards[1]),900,'the agent keeps its place');
  assert.deepEqual(errors,[]);console.log('Newer things are seen, deleted, returned exactly and never deleted unseen; a refused undo steps aside.');
}finally{await browser?.close();if(server)await closeAppServer(server);await rm(root,{recursive:true,force:true});}
