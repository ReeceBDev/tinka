import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {applyOperation,validateWorkspaceState} from '../lib/workspace.mjs';
import {workspaceRoot} from '../lib/store.mjs';

// A newer Tinka saved things this one does not know. Saves that do not touch them go
// through and leave their bytes on disk alone; saves that would change them refuse.
const box = {width:200,height:100};
const base = (id,more={}) => ({id,type:'text',text:id,x:0,y:0,...box,color:'#63724f',...more});
const area = (id,container,more={}) => base(id,{type:'region',text:'',x:4000,y:0,container,...more});

// Each puts one unknown thing on the board and says how a person could touch it.
const unknown = {
  'a kind': {
    put:b => { const thing = base('new',{type:'table',rows:[['a',1.5],['ä “b”',null]],text:undefined}); b.decorations.push(thing); return thing; },
    touch:{move:['translatePlacements',{placementIds:[],decorationIds:['new'],dx:1,dy:1}],
      edit:['updateDecoration',{decorationId:'new',patch:{color:'#000000'}}],
      'turn into a text':['updateDecoration',{decorationId:'new',patch:{type:'text',text:'x'}}],
      copy:['duplicateOccurrences',{decorationIds:['new'],placementIds:[],dx:9,dy:9}],
      'replace the list':['updateBoard',{patch:{decorations:[base('loose')]}}]},
    drop:{delete:['remove',{placementIds:[],decorationIds:['new']}],'delete alone':['removeDecoration',{decorationId:'new'}]},
  },
  'a shape': {
    put:b => { const thing = base('new',{type:'region',shape:'hexagon',corners:6}); b.decorations.push(thing); return thing; },
    touch:{'give a known shape':['updateDecoration',{decorationId:'new',patch:{shape:'ellipse'}}]},
    drop:{delete:['remove',{placementIds:[],decorationIds:['new']}]},
  },
  'a place an arrow holds on to': {
    put:b => { const thing = base('new',{type:'line',from:{decorationId:'loose',side:'middle'},to:{x:9,y:9}}); b.decorations.push(thing); return thing; },
    touch:{'point elsewhere':['updateDecoration',{decorationId:'new',patch:{from:{x:0,y:0}}}]},
  },
  'a layout': {
    put:b => { const thing = area('new',{layout:'columns',children:['inside',{placementId:b.placements.find(p => p.itemId === 'held').id}],names:['Now','Next']}); b.decorations.push(thing); return thing; },
    touch:{'take one out':['moveContainerMember',{member:{decorationId:'inside'},containerId:null,x:0,y:0}],
      'put one in':['moveContainerMember',{member:{decorationId:'loose'},containerId:'new'}],
      'move one in it':['updateDecoration',{decorationId:'inside',patch:{x:77}}],
      'give a known layout':['updateDecoration',{decorationId:'new',patch:{container:{layout:'grid',children:[]}}}]},
    drop:{'delete one in it':['remove',{placementIds:[],decorationIds:['inside']}],
      'delete the card in it':thing => ['remove',{placementIds:[thing.container.children[1].placementId]}],
      'delete the item of one in it':['deleteItem',{itemIds:['held'],boardId:undefined}],
      delete:['remove',{placementIds:[],decorationIds:['new']}],
      'delete it and one in it':['remove',{placementIds:[],decorationIds:['new','inside']}]},
  },
  'a field in a container': {
    put:b => { const thing = area('new',{layout:'vertical',children:['inside'],slots:{inside:2}}); b.decorations.push(thing); return thing; },
    touch:{'set the gap':['updateDecoration',{decorationId:'new',patch:{container:{layout:'vertical',children:['inside'],gap:4}}}]},
  },
  'a container without children': {
    put:b => { const thing = area('new',{layout:'map',nodes:{a:['inside']}}); b.decorations.push(thing); return thing; },
    touch:{'put one in':['moveContainerMember',{member:{decorationId:'loose'},containerId:'new'}]},
    drop:{delete:['remove',{placementIds:[],decorationIds:['new']}]},
  },
  'a kind inside a container': {
    put:b => { const thing = base('new',{type:'table',rows:[]}); b.decorations.push(thing,area('known',{layout:'vertical',children:['new']})); return thing; },
    touch:{'take it out':['moveContainerMember',{member:{decorationId:'new'},containerId:null,x:0,y:0}],
      'move all of it':['translatePlacements',{placementIds:[],decorationIds:['known'],dx:5,dy:5}]},
    drop:{delete:['remove',{placementIds:[],decorationIds:['new']}]},
  },
  'a field in a group': {
    put:b => { const thing = {id:'new',placementIds:[],decorationIds:['loose','inside'],name:'Team'}; b.groups = [thing]; return thing; },
    touch:{ungroup:['ungroupOccurrences',{groupId:'new'}],'delete a member':['remove',{placementIds:[],decorationIds:['loose']}],
      'group with more':['groupOccurrences',{placementIds:[],decorationIds:['loose','other']}]},
    drop:{ungroup:['ungroupOccurrences',{groupId:'new',includeNewer:true}],'delete a member':['remove',{placementIds:[],decorationIds:['loose'],includeNewer:true}]},
  },
  'a field in a group of three': {
    put:b => { const thing = {id:'new',placementIds:[],decorationIds:['loose','inside','other'],name:'Team'}; b.groups = [thing]; return thing; },
    touch:{'delete all but one':['remove',{placementIds:[],decorationIds:['loose','other']}]},
    drop:{'delete a member':['remove',{placementIds:[],decorationIds:['loose']}]},
  },
  'a face of a card': {
    put:b => { const thing = b.placements.find(p => p.itemId === 'held'); thing.presentation = {mode:'poster',tape:true}; return thing; },
    touch:{move:p => ['updatePlacement',{placementId:p.id,patch:{x:5}}],'choose a known one':p => ['updatePlacement',{placementId:p.id,patch:{presentation:{mode:'card'}}}]},
    drop:{delete:p => ['remove',{placementIds:[p.id],decorationIds:[]}]},
  },
  'a background': {
    put:b => { b.background = {color:'sunset',grain:2}; return b.background; },
    touch:{'choose a color':['updateBoard',{patch:{background:{color:'#ffffff'}}}],'take it away':['updateBoard',{patch:{background:null}}]},
  },
  'a kind of item': {
    file:'items/held.json',
    put:(b,item) => { item.content = {kind:'calendar',days:{'2026-12-24':['tree']}}; return item.content; },
    touch:{rename:['updateItem',{itemId:'held',patch:{title:'x'},boardId:undefined}],'make it a note':['updateItem',{itemId:'held',patch:{content:{kind:'note',text:''}},boardId:undefined}]},
    // The item keeps its words; it is only marked as deleted.
    drop:{delete:['deleteItem',{itemIds:['held'],boardId:undefined}]},
  },
};

async function fixture(t, {put,file = 'boards/b.json'}) {
  const root = await mkdtemp(path.join(tmpdir(),'tinka-leave-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  const config = {boardsRoot:path.join(root,'boards')};
  await mkdir(config.boardsRoot);
  const op = (type,args={}) => { const all = {type,boardId:'b',...args}; if (all.boardId === undefined) delete all.boardId; return applyOperation(config,all); };
  await op('createBoard',{id:'b',title:'Board'});
  await op('createBoard',{id:'c',title:'Other',boardId:undefined});
  const placed = {};
  for (const [index,id] of ['held','mine','gone'].entries())
    placed[id] = (await op('createItem',{item:{id,title:id},placement:{x:index*300,y:1000,...box}})).result.placementIds[0];
  for (const [index,id] of ['loose','inside','other','third'].entries()) await op('createDecoration',{decoration:base(id,{x:index*300,y:2000})});
  const at = name => path.join(workspaceRoot(config),name), json = async name => JSON.parse(await readFile(at(name),'utf8'));
  const board = await json('boards/b.json'), item = await json('items/held.json');
  const thing = put(board,item);
  for (const [name,value] of [['boards/b.json',board],['items/held.json',item]]) await writeFile(at(name),JSON.stringify(value,null,2) + '\n');
  // The thing exactly as it stands in the file, line by line with its indentation.
  const lines = JSON.stringify(thing,null,2).split('\n').slice(1);
  const raw = async () => (await readFile(at(file),'utf8'));
  const saved = await raw(), indent = saved.match(new RegExp(`\\n( *)${lines[0].trim().replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}\\n`))[1].length - 2;
  const bytes = lines.map(line => ' '.repeat(indent) + line).join('\n');
  assert.ok(saved.includes(bytes),'the test found the thing on disk');
  const kept = async label => assert.ok((await raw()).includes(bytes),`${label} changed the unknown thing`);
  const files = async () => Promise.all(['boards/b.json','boards/c.json','items/held.json','workspace.json'].map(name => readFile(at(name),'utf8')));
  return {config,op,placed,thing,kept,files,json};
}

for (const [name,entry] of Object.entries(unknown)) {
  test(`${name} this version does not know survives every save beside it`,async t => {
    const f = await fixture(t,entry), {op,placed} = f;
    const save = async (label,...args) => { const answer = await op(...args).catch(error => { throw new Error(`${label}: ${error.message}`,{cause:error}); }); await f.kept(label); return answer; };
    await save('new card','createItem',{item:{title:'New'},placement:{x:0,y:3000,...box}});
    await save('new text','createDecoration',{decoration:base('typed',{x:0,y:3300})});
    await save('typing','updateDecoration',{decorationId:'typed',patch:{text:'Some words',height:140}});
    const moved = await save('moving','translatePlacements',{placementIds:[placed.mine],decorationIds:['typed'],dx:10,dy:10,restack:'drop'});
    await save('undo','restoreMovement',{history:moved.history});
    await save('typing in one of its things','updateDecoration',{decorationId:'inside',patch:{text:'More words'}});
    await save('new container','createDecoration',{decoration:area('mine-too',{layout:'vertical',children:['third',{placementId:placed.mine}]},{y:5000})});
    await save('leaving a container','moveContainerMember',{member:{placementId:placed.mine},containerId:null,x:0,y:6000});
    await save('grouping','groupOccurrences',{placementIds:[placed.mine],decorationIds:['typed']});
    await save('copying','duplicateOccurrences',{placementIds:[placed.mine],decorationIds:['typed'],dx:50,dy:50});
    const removed = await save('deleting','remove',{placementIds:[placed.mine],decorationIds:['typed']});
    await save('undoing that','restoreMovement',{history:removed.history});
    await save('to the front','restackOccurrences',{placementIds:[placed.mine],to:'front'});
    await save('renaming a card','updateItem',{itemId:'mine',patch:{title:'Renamed'},boardId:undefined});
    await save('a star','review',{itemId:'mine',patch:{star:true},boardId:undefined});
    await save('to another board','move',{sourceBoardId:'b',targetBoardId:'c',placementIds:[placed.mine],boardId:undefined});
    await save('deleting an item','deleteItem',{itemIds:['gone'],boardId:undefined});
    await save('renaming the board','updateBoard',{patch:{title:'Renamed'}});
    await save('work on another board','createDecoration',{boardId:'c',decoration:base('elsewhere')});
  });
  test(`${name} this version does not know is never changed, replaced or deleted along with something else`,async t => {
    const f = await fixture(t,entry);
    for (const [label,how] of Object.entries(entry.touch)) {
      const before = await f.files();
      const error = await f.op(...(typeof how === 'function' ? how(f.thing) : how)).then(() => null,error => error);
      assert.ok(error,`${label} went through`);
      assert.ok(error.status >= 400 && error.status < 500,`${label}: ${error.stack}`);
      assert.deepEqual(await f.files(),before,`${label} was refused but wrote something`);
    }
  });
  for (const [label,how] of Object.entries(entry.drop || {}))
    test(`${name} this version does not know: ${label}, and undo returns it exactly`,async t => {
      const f = await fixture(t,entry), [type,args] = typeof how === 'function' ? how(f.thing) : how;
      const others = async () => (await f.json('boards/b.json')).decorations.filter(d => !(args.decorationIds || [args.decorationId]).includes(d.id) && d.id !== 'new' && !d.container);
      const before = await others(), dropped = await f.op(type,args);
      assert.deepEqual(await others(),before,'the rest stays');
      if (type === 'deleteItem') { assert.ok((await f.json('items/held.json')).deletedAt); return; }
      // An agent works on; undo, redo and undo again.
      await f.op('createDecoration',{decoration:base('agent',{x:0,y:7000})});
      const back = await f.op('restoreMovement',{history:dropped.history});
      await f.kept('undo');
      const again = await f.op('restoreMovement',{history:back.history});
      await f.op('restoreMovement',{history:again.history});
      await f.kept('undo after redo');
      assert.ok((await f.json('boards/b.json')).decorations.some(d => d.id === 'agent'));
    });
}

test('what is not shown is named before a group or a board takes it along',async t => {
  const g = await fixture(t,unknown['a field in a group']);
  for (const args of [['ungroupOccurrences',{groupId:'new'}],['remove',{placementIds:[],decorationIds:['loose']}]])
    await assert.rejects(g.op(...args),error => error.status === 409 && error.code === 'NEWER_THINGS_HIDDEN' && /settings of a group/.test(error.message));
  for (const name of ['a kind','a layout','a background','a kind of item','a face of a card']) {
    const f = await fixture(t,unknown[name]), owner = (await f.json('boards/b.json')).ownerItemId, files = await f.files();
    const drop = more => f.op('deleteItem',{itemIds:[owner],boardId:undefined,...more});
    await assert.rejects(drop({}),error => error.code === 'NEWER_THINGS_HIDDEN' && /things on that board/.test(error.message),name);
    assert.deepEqual(await f.files(),files);
    await drop({includeNewer:true});
    await f.kept(`${name}: deleting its board`);
  }
  const plain = await fixture(t,unknown['a kind']);
  await plain.op('deleteItem',{itemIds:[(await plain.json('boards/c.json')).ownerItemId],boardId:undefined});
});

test('a card takes extra fields of a newer Tinka along to another board',async t => {
  const f = await fixture(t,{put:b => Object.assign(b.placements.find(p => p.itemId === 'held'),{day:'2026-12-24',tilt:{deg:2}})});
  const moved = await f.op('move',{sourceBoardId:'b',targetBoardId:'c',placementIds:[f.placed.held],boardId:undefined});
  const card = (await f.json('boards/c.json')).placements.find(p => p.itemId === 'held');
  assert.deepEqual([card.day,card.tilt],['2026-12-24',{deg:2}]);
  assert.notEqual(card.id,f.placed.held);
  assert.equal(card.removedAt,undefined);
  await f.op('restoreMovement',{history:moved.history});
  await f.kept('undoing the move');
});

test('a whole workspace is still checked in full when nothing was saved before it',async t => {
  const f = await fixture(t,unknown['a kind']), all = async names => Object.fromEntries(await Promise.all(names.map(async name => { const value = await f.json(name); return [value.id,value]; })));
  const metadata = await f.json('workspace.json'), boards = await all(['boards/b.json','boards/c.json']);
  const items = await all([...Object.values(boards).map(b => `items/${b.ownerItemId}.json`),'items/held.json','items/mine.json','items/gone.json']);
  assert.throws(() => validateWorkspaceState({metadata,items,boards}),{status:400});
});

test('new things are checked as before, also beside an unknown one',async t => {
  const f = await fixture(t,unknown['a kind']);
  await assert.rejects(f.op('createDecoration',{decoration:base('bad',{type:'table'})}),{status:400});
  await assert.rejects(f.op('updateDecoration',{decorationId:'loose',patch:{shape:'hexagon'}}),{status:400});
  await assert.rejects(f.op('updateBoard',{patch:{decorations:[f.thing,{...f.thing,id:'copy'}]}}),{status:400});
});
