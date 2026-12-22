// "When did this last change?": the content decides whether, the clock says when.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,readdir,realpath,rm,stat,utimes,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import {main} from '../cli.mjs';
import {loadConfig} from '../lib/config.mjs';
import {applyOperation,getBoardSnapshot,readWorkspace,workspaceView} from '../lib/workspace.mjs';
import {migrateLegacy} from '../lib/migrate.mjs';
import {saveDocument} from '../lib/documents.mjs';
import {commitStore} from '../lib/store.mjs';
import {discoveryCatalog} from '../lib/discovery.mjs';
import {boardChanges,changeDates,listWorkspace} from '../lib/recent.mjs';
import {contentSum,lastWrite,time} from '../lib/changes.mjs';
import {parseMarkdown,MARKDOWN_TEXT_MODEL} from '../public/markdown-document.js';

const person={id:'reviewer',label:'Reviewer',kind:'human'},OLD='2026-03-01T09:00:00.000Z';
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function fixture(t){
  const root=await mkdtemp(path.join(os.tmpdir(),'tinka-changes-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const boards=path.join(root,'boards'),store=path.join(boards,'.tinka'),config={boardsRoot:boards,workspaceRoot:store,configPath:path.join(root,'config.json')};
  await mkdir(boards);await writeFile(path.join(boards,'a.html'),'<p>1</p>');
  const file=(collection,id)=>path.join(store,collection,`${id}.json`);
  const read=async(collection,id)=>JSON.parse(await readFile(file(collection,id),'utf8'));
  // Another program or an older app writes a document; its disk time is its own stamp.
  const edit=async(collection,id,change,{touch=true}={})=>{const value=await read(collection,id);change(value);await writeFile(file(collection,id),JSON.stringify(value,null,2)+'\n');if(touch)await utimes(file(collection,id),new Date(value.updatedAt),new Date(value.updatedAt));return value;};
  const op=async(type,data={})=>{await wait(3);return applyOperation(config,{type,...data});};
  const stamps=async()=>{const result={};for(const collection of ['items','boards'])for(const name of await readdir(path.join(store,collection)).catch(()=>[]))if(name.endsWith('.json')){const value=await read(collection,name.slice(0,-5));result[value.id]=value.changed;}return result;};
  const dates=async()=>changeDates(config,await discoveryCatalog(config));
  await op('updateWorkspace',{patch:{resourceRoots:{files:{path:'..'}}}});
  return {root,boards,store,config,file,read,edit,op,stamps,dates};
}
const note=(id,title=id)=>({id,title,content:{kind:'note',text:`${title} text`}});
const age=(value,at=OLD)=>{delete value.changed;value.createdAt=value.updatedAt=at;};

test('every write: only content changes move a date',async t=>{
  const f=await fixture(t),s={};
  const placement=async(board,item)=>(await f.read('boards',board)).placements.find(p=>p.itemId===item&&!p.removedAt).id;
  const clip=async(item,board)=>{const w=await readWorkspace(f.config);return {version:1,workspaceId:w.workspaceId,placements:[w.boards.find(b=>b.id===board).placements.find(p=>p.itemId===item)],items:{[item]:w.items.find(i=>i.id===item)},boards:{}};};
  // [what is written, operation, the documents whose date moves]; NEW stands for a created one.
  const rows=[
    ['create a board','createBoard',()=>({id:'A',title:'A'}),['A','NEW']],
    ['create a nested board','createBoard',()=>({id:'B',title:'B',parentBoardId:'A'}),['A','B','NEW']],
    ['create a Tinka','createItem',()=>({boardId:'A',item:{id:'t',title:'T',content:{kind:'html',resource:{rootId:'files',path:'a.html'}}}}),['A','t']],
    ['create a note','createItem',()=>({boardId:'A',item:note('n')}),['A','n'],async()=>{s.t=await placement('A','t');s.n=await placement('A','n');}],
    ['edit a title','updateItem',()=>({itemId:'t',patch:{title:'T2'}}),['t']],
    ['edit content','updateItem',()=>({itemId:'n',patch:{content:{kind:'note',text:'again'}}}),['n']],
    ['save the same value','updateItem',()=>({itemId:'t',patch:{title:'T2'}}),[]],
    ['build status','updateItem',()=>({itemId:'t',patch:{build:{state:'building',message:'x',updatedAt:1}}}),[]],
    ['star','review',()=>({itemId:'t',patch:{star:true}}),[]],
    ['review note','review',()=>({itemId:'t',patch:{note:'nice'}}),[]],
    ['vote','vote',()=>({itemId:'t',actor:person,value:'yes'}),[]],
    ['comment','addComment',()=>({id:'c',boardId:'A',itemId:'t',author:person,body:'hm'}),[]],
    ['move','updatePlacement',()=>({boardId:'A',placementId:s.t,patch:{x:900,y:50}}),[],r=>{s.undo=r.history;}],
    ['undo a move','restoreMovement',()=>({history:s.undo}),[]],
    ['resize','updatePlacement',()=>({boardId:'A',placementId:s.t,patch:{width:500}}),[]],
    ['icon and paper','updatePlacement',()=>({boardId:'A',placementId:s.t,patch:{presentation:{mode:'icon',paper:'#ffeecc'}}}),[]],
    ['restack','restackOccurrences',()=>({boardId:'A',placementIds:[s.t],to:'front'}),[]],
    ['tidy','arrangePlacements',()=>({boardId:'A',placements:[{id:s.t,x:0,y:0}]}),[]],
    ['empty text block','createDecoration',()=>({boardId:'A',decoration:{id:'d',type:'text',text:'',x:0,y:0}}),[]],
    ['type into it','updateDecoration',()=>({boardId:'A',decorationId:'d',patch:{text:'Hello'}}),['A']],
    ['resize and recolour text','updateDecoration',()=>({boardId:'A',decorationId:'d',patch:{width:600,textSize:'large',color:'#ff0000'}}),[]],
    ['draw an arrow','createDecoration',()=>({boardId:'A',decoration:{id:'l',type:'line',from:{placementId:s.t,side:'right'},to:{x:5,y:5}}}),['A']],
    ['re-route it','updateDecoration',()=>({boardId:'A',decorationId:'l',patch:{route:'curved'}}),[]],
    ['group','groupOccurrences',()=>({boardId:'A',placementIds:[s.t,s.n],decorationIds:[]}),[],r=>{s.group=r.result.groupId;}],
    ['ungroup','ungroupOccurrences',()=>({boardId:'A',groupId:s.group}),[]],
    ['background','updateBoard',()=>({boardId:'A',patch:{background:{color:'#eeeeee'}}}),[]],
    ['comparison order','updateBoard',()=>({boardId:'A',patch:{reviewOrder:[s.n,s.t]}}),[]],
    ['rename a board','updateBoard',()=>({boardId:'A',patch:{title:'A2'}}),['A']],
    ['Home layout','updateWorkspace',()=>({patch:{homeLayout:{A:{x:0,y:0,width:300,height:300}}}}),[]],
    ['archive on a board','archive',()=>({boardId:'A',placementIds:[s.t],archived:true}),[]],
    ['restore on a board','archive',()=>({boardId:'A',placementIds:[s.t],archived:false}),[]],
    ['archive everywhere','archiveItem',()=>({itemIds:['t'],archived:true}),[]],
    ['restore everywhere','archiveItem',()=>({itemIds:['t'],archived:false}),[]],
    ['drag copy','duplicateOccurrences',()=>({boardId:'A',placementIds:[s.t],dx:50,dy:50}),['A']],
    ['duplicate','duplicate',()=>({itemId:'t',targetBoardId:'A'}),['A','NEW']],
    ['paste','pastePlacements',async()=>({targetBoardId:'B',targetPosition:{x:0,y:0},clipboard:await clip('n','A')}),['B','NEW']],
    ['move to another board','move',()=>({sourceBoardId:'A',placementIds:[s.n],targetBoardId:'B'}),['A','B']],
    ['reference','reference',()=>({itemIds:['t'],targetBoardId:'B'}),['B']],
    ['feature on the parent','reference',async()=>({sourceBoardId:'B',targetBoardId:'A',placementIds:[await placement('B','n')],featureOnParent:true}),['A']],
    ['delete text','removeDecoration',()=>({boardId:'A',decorationId:'d'}),['A']],
    ['remove','remove',()=>({boardId:'A',placementIds:[s.t]}),['A']],
  ];
  let before=await f.stamps();
  for(const [label,type,data,expected,then] of rows){
    const result=await f.op(type,await data());await then?.(result);
    const after=await f.stamps(),moved=new Set();
    for(const [id,stamp] of Object.entries(after)){
      if(!stamp){assert.ok(!before[id],`${label}: ${id} lost its date`);continue;}
      if(before[id]?.at!==stamp.at)moved.add(before[id]||expected.includes(id)?id:'NEW');
    }
    assert.deepEqual([...moved].sort(),[...expected].sort(),label);
    before=after;
  }
  assert.deepEqual((await f.stamps()).t.what,['renamed','added'],'an edit soon after adding is still the adding');
  await assert.rejects(f.op('updateItem',{itemId:'t',patch:{changed:{at:OLD}}}));
});

test('a first write that is not a change carries the earlier date in, even after an older app left it stale',async t=>{
  const f=await fixture(t);await f.op('createBoard',{id:'A',title:'A'});await f.op('createItem',{boardId:'A',item:note('n')});
  await f.edit('items','n',value=>{age(value);value.updatedAt='2026-04-01T09:00:00.000Z';});
  await f.op('review',{itemId:'n',patch:{star:true}});
  let saved=await f.read('items','n');
  assert.equal(saved.changed.at,'2026-04-01T09:00:00.000Z');assert.equal(saved.changed.atMost,true,'that stamp may have been a star');
  // 1.18 keeps the field, edits the words and moves updatedAt; then a star arrives here.
  await f.edit('items','n',value=>{value.content.text='written by 1.18';value.updatedAt='2026-05-01T09:00:00.000Z';});
  await f.op('review',{itemId:'n',patch:{star:false}});saved=await f.read('items','n');
  assert.equal(saved.changed.at,'2026-05-01T09:00:00.000Z');assert.equal(saved.changed.sum,contentSum('items',saved));
  await f.op('vote',{itemId:'n',actor:person,value:'yes'});assert.equal((await f.read('items','n')).changed.at,'2026-05-01T09:00:00.000Z','votes use the scoped write path');
});

test('a copy pasted by 1.18 does not inherit the original date',async t=>{
  const f=await fixture(t);await f.op('createBoard',{id:'A',title:'A'});await f.op('createItem',{boardId:'A',item:note('n')});
  const original=await f.read('items','n');
  assert.notEqual(contentSum('items',original),contentSum('items',{...original,id:'copy'}));
  // 1.18 pastes unknown fields along with the rest.
  const added=(await f.op('duplicate',{itemId:'n',targetBoardId:'A'})).result,id=added.itemId||added.itemIds[0];
  const stale={at:OLD,what:['added'],sum:original.changed.sum};
  const copy=await f.edit('items',id,value=>{Object.assign(value,{title:original.title,content:original.content,changed:stale});});
  const date=(await f.dates()).items.get(id);assert.equal(new Date(date.at).toISOString(),copy.updatedAt);
});

test('boards from before: a stamp later than what can be proven is used and marked',async t=>{
  const f=await fixture(t),later='2026-06-01T09:00:00.000Z';
  for(const id of ['same','renamed','referenced'])await f.op('createBoard',{id,title:id});
  for(const id of ['same','renamed'])await f.op('createItem',{boardId:id,item:note(`${id}-note`)});
  await f.op('reference',{itemIds:['same-note'],targetBoardId:'referenced'});
  for(const id of ['same','renamed','referenced'])await f.edit('boards',id,value=>{age(value);if(id!=='same')value.updatedAt=later;});
  for(const id of ['same-note','renamed-note'])await f.edit('items',id,value=>age(value));
  const {own}=await f.dates(),shown=id=>[new Date(own.get(id).at).toISOString(),own.get(id).basis];
  assert.deepEqual(shown('same'),[OLD,'recorded']);
  assert.deepEqual(shown('renamed'),[later,'atMost'],'no drawn text, still not provable');
  assert.deepEqual(shown('referenced'),[later,'atMost']);
  // A star or an archive stamp on an old Tinka: updatedAt, marked; never createdAt.
  await f.edit('items','same-note',value=>{value.updatedAt=later;value.review.updatedAt=Date.parse(later);});
  const item=(await f.dates()).items.get('same-note');assert.deepEqual([new Date(item.at).toISOString(),item.basis],[later,'atMost']);
});

test('migrated boards and Tinkas say their dates are estimates',async t=>{
  const root=await mkdtemp(path.join(os.tmpdir(),'tinka-changes-migrate-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const configPath=path.join(root,'config.json'),boards=path.join(root,'boards');
  await main(['init','--config',configPath,'--boards',boards,'--label','Dates']);await main(['board','create','legacy','--config',configPath,'--title','Before']);
  await writeFile(path.join(boards,'legacy','rounds.json'),JSON.stringify({rounds:[{id:'r',title:'R',concepts:[{id:'a',name:'Alpha',path:'experiments/alpha/index.html'}]}],revisions:{}}));
  await mkdir(path.join(boards,'legacy','experiments','alpha'),{recursive:true});await writeFile(path.join(boards,'legacy','experiments','alpha','index.html'),'<p>a</p>');
  const config=await loadConfig(configPath);await migrateLegacy(config,{dryRun:false});
  const w=await readWorkspace(config);assert.ok(w.items.length>=2);
  for(const value of [...w.items,...w.boards])assert.equal(value.changed.atMost,true,value.title);
  const {boards:rolled}=await changeDates(config,await discoveryCatalog(config));assert.notEqual(rolled.get('legacy').basis,'recorded');
});

test('Tinka\'s own writes that leave updatedAt alone are not mistaken for copies',async t=>{
  const f=await fixture(t),text='# Doc\n\nThe first passage stays exactly here.\n';await writeFile(path.join(f.boards,'d.md'),text);
  await f.op('createBoard',{id:'A',title:'A'});
  await f.op('createItem',{boardId:'A',item:{id:'md',title:'Doc',content:{kind:'markdown',resource:{rootId:'files',path:'d.md'}}}});
  await f.op('createItem',{boardId:'A',item:note('n')});
  const plain=parseMarkdown(text).text,quote='The first passage stays exactly here.',start=plain.indexOf(quote);
  await f.op('addHighlight',{itemId:'md',id:'h',author:person,anchor:{kind:'text',quote,prefix:plain.slice(0,start),suffix:plain.slice(start+quote.length),start,end:start+quote.length,sourceRevision:'sha256:'+createHash('sha256').update(text).digest('hex'),textModel:MARKDOWN_TEXT_MODEL}});
  const pn=(await f.read('boards','A')).placements.find(p=>p.itemId==='n').id;
  await f.op('createDecoration',{boardId:'A',decoration:{id:'l',type:'line',from:{placementId:pn,side:'right'},to:{x:5,y:5}}});
  // Both documents were last stamped long ago; then Tinka rewrites them now.
  await f.edit('items','md',value=>{value.updatedAt=OLD;value.changed.at=OLD;});await f.edit('boards','A',value=>{value.updatedAt=OLD;value.changed.at=OLD;});
  const saved=await saveDocument(f.config,'md',{text:'# Doc\n\nA new line above it.\n\nThe first passage stays exactly here.\n'});
  assert.deepEqual(saved.reanchored.highlights,['h']);
  await f.op('archiveItem',{itemIds:['n'],archived:true});
  const md=await f.read('items','md'),board=await f.read('boards','A');
  assert.equal(md.updatedAt,OLD,'the meaning of updatedAt is untouched');assert.equal(board.updatedAt,OLD);
  assert.ok(Date.parse(md.changed.wrote)>Date.parse(OLD));assert.ok(Date.parse(board.changed.wrote)>Date.parse(OLD));assert.equal(board.changed.at,OLD);
  const date=(await f.dates()).items.get('md');assert.equal(date.basis,'file');assert.ok(Date.now()-date.at<60e3,'the edit counts, although Tinka rewrote the metadata beside it');
  // The same, as 1.18 leaves it: no written time, only the moved highlight's own date.
  const older=await f.read('items','md');delete older.changed;assert.ok(lastWrite(older)>Date.parse(OLD));
  await f.edit('items','md',value=>{delete value.changed;},{touch:false});await f.edit('boards','A',value=>{delete value.changed;},{touch:false});
  assert.equal((await f.dates()).items.get('md').basis,'file');
});

test('a date reaches every board above it once, and names what moved it',async t=>{
  const f=await fixture(t);await f.op('createBoard',{id:'top',title:'Top'});await f.op('createBoard',{id:'mid',title:'Mid',parentBoardId:'top'});await f.op('createBoard',{id:'leaf',title:'Leaf',parentBoardId:'mid'});
  await f.op('createBoard',{id:'other',title:'Other'});await f.op('createItem',{boardId:'leaf',item:note('n','Note')});
  const leafItem=(await f.read('boards','leaf')).ownerItemId;await f.op('reference',{itemIds:[leafItem],targetBoardId:'other'});
  for(const id of ['top','mid','leaf','other'])await f.edit('boards',id,value=>{value.changed.at=OLD;});
  await f.op('updateItem',{itemId:'n',patch:{title:'Note 2'}});
  const at=(await f.read('items','n')).changed.at,home=await workspaceView(f.config,'home',{covers:false,changes:true});
  const top=home.boards.find(board=>board.id==='top').changed;assert.equal(top.at,at);assert.deepEqual(top.via,{type:'item',id:'n',title:'Note 2'});
  const changes=await boardChanges(f.config,'top');assert.equal(changes.boards.mid.at,at);assert.equal(changes.boards.top.at,at);
  assert.equal((await boardChanges(f.config,'other')).boards.leaf.at,at);
  assert.equal((await workspaceView(f.config,'home',{covers:false})).boards[0].changed,undefined);
});

test('a run is one entry, and a new nested board is not also its parent\'s news',async t=>{
  const f=await fixture(t);
  await f.op('createBoard',{id:'P',title:'Parent'});await f.op('createItem',{boardId:'P',item:note('old')});
  for(const [c,id] of [['boards','P'],['items','old']])await f.edit(c,id,value=>{value.createdAt=value.updatedAt=value.changed.at=OLD;});
  await f.op('createBoard',{id:'C',title:'Child',parentBoardId:'P'});await wait(5);
  for(let i=0;i<10;i++)await f.op('createItem',{boardId:'C',item:note(`n${i}`)});
  const list=await listWorkspace(f.config,{view:'list',group:'board'});
  assert.deepEqual(list.entries.map(entry=>entry.board.id),['C','P']);
  const [child,parent]=list.entries;
  assert.equal(child.boardAdded,true);assert.equal(child.total,10);assert.deepEqual(child.counts,{added:10,edited:0});assert.equal(child.rows.length,8);assert.equal(child.placementIds.length,10);
  assert.equal(child.rows[0].id,'n9');assert.deepEqual(child.board.trail,[{id:'P',title:'Parent'}]);assert.equal(parent.changed.at,OLD);
  // Beyond 30 minutes is another run.
  await f.edit('items','n0',value=>{value.changed.at=new Date(Date.now()-31*60e3).toISOString();});
  assert.equal((await listWorkspace(f.config,{view:'list',group:'board'})).entries[0].total,9);
});

test('a date problem never stops a save',async t=>{
  const f=await fixture(t);await f.op('createBoard',{id:'A',title:'A'});await f.op('createItem',{boardId:'A',item:note('n')});
  for(const bad of [1.7e18,-1e300,Infinity,NaN,'soon',null,{}])assert.equal(time(bad),0,String(bad));
  for(const bad of [1.7e18,'soon']){
    await f.edit('items','n',value=>{age(value);value.updatedAt=bad;value.review.star=false;},{touch:false});
    await f.op('review',{itemId:'n',patch:{star:true}});
    const saved=await f.read('items','n');assert.equal(saved.review.star,true);assert.deepEqual([saved.changed.at,saved.changed.atMost],[OLD,true],'its creation is the only real date left');
  }
  // Any error while working out the date: the document is written, its earlier record stays.
  const board=await f.read('boards','A'),workspace=JSON.parse(await readFile(path.join(f.store,'workspace.json'),'utf8')),{changed,...unrecorded}=board;
  const broken={n:{get createdAt(){throw new Error('no date');}}};
  await commitStore(await realpath(f.store),{metadata:workspace,items:broken,boards:{A:unrecorded},threads:{}},{metadata:workspace,items:{},boards:{A:{...unrecorded,title:'Saved anyway'}},threads:{}});
  const saved=await f.read('boards','A');assert.equal(saved.title,'Saved anyway');assert.equal(saved.changed,undefined);
});

test('viewing writes nothing',async t=>{
  const f=await fixture(t);await f.op('createBoard',{id:'A',title:'A'});await f.op('createItem',{boardId:'A',item:note('n')});await f.edit('items','n',value=>age(value));
  const files=async()=>{const result={};for(const dir of ['','items','boards'])for(const name of await readdir(path.join(f.store,dir)))if(name.endsWith('.json'))result[`${dir}/${name}`]=[(await stat(path.join(f.store,dir,name),{bigint:true})).mtimeNs,await readFile(path.join(f.store,dir,name),'utf8')];return result;};
  const before=await files();
  await listWorkspace(f.config,{view:'list'});await listWorkspace(f.config,{view:'list',group:'board'});await listWorkspace(f.config,{view:'list',query:'text'});
  await boardChanges(f.config,'A');await getBoardSnapshot(f.config,'A');for(const view of ['home','graph'])await workspaceView(f.config,view,{changes:true});
  assert.deepEqual(await files(),before);
});
