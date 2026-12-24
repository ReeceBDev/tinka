import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac,createHash} from 'node:crypto';
import {mkdir,mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {applyOperation,getBoardSnapshot,readWorkspace} from '../lib/workspace.mjs';
import {structuralBaseline} from '../public/structural-guard.js';
import {mergeList} from '../lib/undo-step.mjs';

// A person takes a step, an agent works on the same board, the person presses ⌘Z.
const box = {width:200,height:100};
const label = (id,more={}) => ({id,type:'text',text:id,x:0,y:0,...box,color:'#63724f',...more});
const container = (id,children,more={}) => ({id,type:'region',text:'',x:1000,y:0,...box,color:'#dbe5d3',container:{layout:'vertical',children},...more});
const refused = {status:409};

async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(),'tinka-beside-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  const config = {boardsRoot:path.join(root,'boards')};
  await mkdir(config.boardsRoot);
  const op = (type,args={}) => applyOperation(config,{type,boardId:'b',...args});
  await op('createBoard',{id:'b',title:'Board'});
  const card = async (id,x=0,y=0) => (await op('createItem',{item:{id,title:id},placement:{x,y,...box}})).result.placementIds[0];
  const read = (id='b') => getBoardSnapshot(config,id);
  const drawn = async id => (await read()).decorations.find(entry => entry.id === id);
  const placed = async id => (await read()).placements.find(entry => entry.id === id);
  const undo = step => op('restoreMovement',{history:step.history});
  // A refusal must leave every saved byte of the board as it was.
  const refuses = async step => {
    const before = await readWorkspace(config);
    await assert.rejects(undo(step),refused);
    assert.deepEqual(await readWorkspace(config),before);
  };
  const draw = decoration => op('createDecoration',{decoration});
  const edit = (decorationId,patch) => op('updateDecoration',{decorationId,patch});
  const place = (placementId,patch) => op('updatePlacement',{placementId,patch});
  // What the browser sends: the baseline from the board it had on screen.
  const guarded = async (operation,operationId='save') => {
    const board = await read();
    const baseline = structuralBaseline({boardId:'b',...operation},{boards:[board],items:board.items,structural:board.structural});
    assert.ok(baseline);
    return () => applyOperation(config,{type:'guarded',operationId,operation:{boardId:'b',...operation},baseline});
  };
  return {config,root,op,card,read,drawn,placed,undo,refuses,draw,edit,place,guarded};
}

test('a move comes back while an agent adds, moves and removes other things, and redo keeps their work too',async t => {
  const f = await fixture(t), mine = await f.card('mine'), other = await f.card('other',400), doomed = await f.card('doomed',800);
  const step = await f.place(mine,{x:50,y:60});
  for (let index = 0; index < 10; index++) await f.card(`agent-${index}`,index*250,500);
  await f.place(other,{x:444});
  await f.op('remove',{placementIds:[doomed]});
  await f.draw(label('note',{x:5,y:900}));
  const during = await f.read();
  const undone = await f.undo(step);
  let now = await f.read();
  assert.deepEqual([(await f.placed(mine)).x,(await f.placed(mine)).y],[0,0]);
  assert.deepEqual(now.placements.filter(p => p.id !== mine),during.placements.filter(p => p.id !== mine));
  assert.deepEqual([now.decorations,now.reviewOrder],[during.decorations,during.reviewOrder]);
  await f.place(other,{x:555});
  await f.undo(undone);
  now = await f.read();
  assert.deepEqual(now.placements.find(p => p.id === mine),during.placements.find(p => p.id === mine));
  assert.equal(now.placements.find(p => p.id === other).x,555);
});

test('the same place of the same card, moved by both, refuses',async t => {
  const f = await fixture(t), a = await f.card('a'), b = await f.card('b2',400);
  const step = await f.op('translatePlacements',{placementIds:[a,b],dx:10,dy:0});
  await f.place(b,{x:999});
  await f.refuses(step);
});

test('the same words changed by both refuse; other fields of the same text do not',async t => {
  const f = await fixture(t);
  await f.draw(label('t'));
  const typed = await f.edit('t',{text:'Person wrote this'});
  await f.edit('t',{color:'#112233'});
  const undone = await f.undo(typed);
  assert.deepEqual([(await f.drawn('t')).text,(await f.drawn('t')).color],['t','#112233']);
  const again = await f.undo(undone);
  await f.edit('t',{text:'Agent wrote this'});
  await f.refuses(again);
  assert.equal((await f.drawn('t')).text,'Agent wrote this');
});

test('undoing a new text refuses once an agent wrote in it, moved it or grouped it, and not for a new neighbour',async t => {
  const f = await fixture(t);
  for (const change of [{text:'Agent added a line'},{x:77},{color:'#112233'}]) {
    const step = await f.draw(label('new'));
    await f.edit('new',change);
    await f.refuses(step);
    await f.op('removeDecoration',{decorationId:'new'});
  }
  const step = await f.draw(label('new'));
  await f.draw(label('agent',{x:700}));
  const group = await f.op('groupOccurrences',{decorationIds:['new','agent']});
  await f.refuses(step);
  await f.op('ungroupOccurrences',{groupId:group.result.groupId});
  await f.undo(step);
  assert.deepEqual((await f.read()).decorations.map(d => d.id),['agent']);
});

test('deleted things come back beside the agent’s new ones, in their old order',async t => {
  const f = await fixture(t), a = await f.card('a'), b = await f.card('b2',300), c = await f.card('c',600);
  for (const id of ['x','y','z']) await f.draw(label(id,{y:400}));
  const before = await f.read();
  const step = await f.op('remove',{placementIds:[b],decorationIds:['y']});
  const added = await f.card('agent',900);
  await f.draw(label('agent-text',{y:700}));
  const during = await f.read();
  await f.undo(step);
  const now = await f.read();
  assert.deepEqual(now.reviewOrder,[a,b,c,added]);
  assert.deepEqual(now.decorations.map(d => d.id),['x','y','z','agent-text']);
  assert.deepEqual(now.placements.find(p => p.id === b),before.placements.find(p => p.id === b));
  assert.deepEqual(now.decorations.find(d => d.id === 'y'),before.decorations.find(d => d.id === 'y'));
  for (const id of [a,c,added]) assert.deepEqual(now.placements.find(p => p.id === id),during.placements.find(p => p.id === id));
});

test('what the agent deleted stays deleted, and the rest of the step still comes back',async t => {
  const f = await fixture(t), a = await f.card('a'), b = await f.card('b2',300);
  await f.draw(label('t'));
  const step = await f.op('translatePlacements',{placementIds:[a,b],decorationIds:['t'],dx:10,dy:10});
  await f.op('remove',{placementIds:[b],decorationIds:['t']});
  await f.undo(step);
  assert.equal((await f.placed(a)).x,0);
  assert.ok((await f.placed(b)).removedAt);
  assert.equal(await f.drawn('t'),undefined);
  const gone = await f.place(a,{x:33});
  await f.op('remove',{placementIds:[a]});
  await f.refuses(gone);
});

test('a card that entered a container gets its old place back, whatever joined the container since',async t => {
  const f = await fixture(t), card = await f.card('card',350,150);
  await f.draw(label('one'));await f.draw(container('main',['one']));
  const loose = await f.placed(card);
  const entered = await f.op('moveContainerMember',{member:{placementId:card},containerId:'main',index:0});
  await f.op('createDecoration',{decoration:label('agent'),containerId:'main'});
  const redo = await f.undo(entered);
  assert.deepEqual(await f.placed(card),loose);
  assert.deepEqual((await f.drawn('main')).container.children,['one','agent']);
  assert.equal((await f.drawn('one')).y,16);
  assert.equal((await f.drawn('agent')).y,128);
  await f.undo(redo);
  assert.deepEqual((await f.drawn('main')).container.children,[{placementId:card},'one','agent']);
  // Somebody took it out again and put it elsewhere: that place is theirs.
  const again = await f.op('moveContainerMember',{member:{placementId:card},containerId:'main',index:2});
  await f.op('moveContainerMember',{member:{placementId:card},containerId:null,x:5000,y:5000});
  await f.refuses(again);
  await f.refuses(entered);
  assert.equal((await f.placed(card)).x,5000);
  // Also when the container itself is gone. Left where the container had it, it goes home.
  for (const moved of [true,false]) {
    await f.place(card,{x:350,y:150});
    await f.draw(container('brief',[]));
    const step = await f.op('moveContainerMember',{member:{placementId:card},containerId:'brief'});
    await f.op('removeDecoration',{decorationId:'brief'});
    if (moved) { await f.place(card,{x:6000});await f.refuses(step); }
    else { await f.undo(step);assert.equal((await f.placed(card)).x,350); }
  }
});

test('container settings, order and children each come back beside an agent’s new line',async t => {
  const f = await fixture(t);
  for (const id of ['one','two']) await f.draw(label(id));
  await f.draw(container('main',['one','two']));
  const grid = await f.edit('main',{container:{layout:'horizontal',children:['two','one'],gap:4}});
  await f.op('createDecoration',{decoration:label('agent'),containerId:'main'});
  await f.undo(grid);
  assert.deepEqual((await f.drawn('main')).container,{layout:'vertical',children:['one','two','agent']});
  const typed = await f.edit('one',{text:'Longer',height:160});
  await f.op('createDecoration',{decoration:label('second'),containerId:'main'});
  await f.undo(typed);
  assert.deepEqual([(await f.drawn('one')).height,(await f.drawn('two')).y],[100,128]);
  assert.equal((await f.drawn('second')).y,352);
});

test('a container that comes back takes its children in, but never one that was moved meanwhile',async t => {
  const f = await fixture(t);
  for (const id of ['one','two']) await f.draw(label(id));
  await f.draw(container('main',['one','two']));
  const before = (await f.read()).decorations;
  const removed = await f.op('removeDecoration',{decorationId:'main'});
  await f.edit('two',{color:'#112233'});
  const redo = await f.undo(removed);
  assert.deepEqual((await f.read()).decorations,before.map(d => d.id === 'two' ? {...d,color:'#112233'} : d));
  const again = await f.undo(redo);
  await f.edit('two',{x:4000});
  await f.refuses(again);
});

test('arrows get their exact fallback point back, and an agent’s arrow to a vanishing thing stays put',async t => {
  const f = await fixture(t), a = await f.card('a'), b = await f.card('b2',600);
  await f.draw({id:'line',type:'line',x:0,y:0,...box,color:'#63724f',text:'',from:{placementId:a,side:'right',fallback:{x:7,y:8}},to:{placementId:b,side:'left',fallback:{x:9,y:10}}});
  const arrow = await f.drawn('line');
  const step = await f.place(a,{x:100});
  assert.notDeepEqual((await f.drawn('line')).from,arrow.from);
  await f.card('agent',0,900);
  const redo = await f.undo(step);
  assert.deepEqual(await f.drawn('line'),arrow);
  await f.undo(redo);
  // The agent moves the other end's card. Only that end is theirs.
  await f.place(b,{x:700});
  await f.undo(step);
  assert.deepEqual((await f.drawn('line')).from,arrow.from);
  assert.deepEqual((await f.drawn('line')).to.fallback,{x:600,y:50});

  const made = await f.draw(label('new',{x:0,y:400}));
  await f.draw({id:'theirs',type:'line',x:0,y:0,...box,color:'#63724f',text:'why?',from:{decorationId:'new',side:'right'},to:{x:900,y:900}});
  await f.undo(made);
  assert.deepEqual((await f.drawn('theirs')).from,{decorationId:'new',side:'right',fallback:{x:200,y:450}});
});

test('stacking comes back when it was not touched, never blocks a move, and refuses only a pure restack',async t => {
  const f = await fixture(t), a = await f.card('a'), b = await f.card('b2',400);
  const dropped = await f.op('updatePlacement',{placementId:a,patch:{x:390},restack:'drop'});
  assert.ok((await f.placed(a)).z > (await f.placed(b)).z);
  const redo = await f.undo(dropped);
  assert.ok((await f.placed(a)).z < (await f.placed(b)).z);
  const forward = await f.undo(redo);
  await f.op('restackOccurrences',{placementIds:[a],to:'back'});
  const z = (await f.placed(a)).z;
  await f.undo(forward);
  assert.deepEqual([(await f.placed(a)).x,(await f.placed(a)).z],[0,z]);
  const front = await f.op('restackOccurrences',{placementIds:[a],to:'front'});
  await f.op('restackOccurrences',{placementIds:[a],to:'back'});
  await f.refuses(front);
});

test('a card deleted from a group rejoins what is left of it',async t => {
  const f = await fixture(t), ids = [await f.card('a'),await f.card('b2',300),await f.card('c',600),await f.card('d',900)];
  await f.op('groupOccurrences',{placementIds:ids});
  const step = await f.op('remove',{placementIds:[ids[1]]});
  await f.op('remove',{placementIds:[ids[3]]});
  await f.undo(step);
  assert.deepEqual((await f.read()).groups[0].placementIds,ids.slice(0,3));
});

test('a move between boards comes back beside new cards and boards, and refuses once its card was touched there',async t => {
  const f = await fixture(t), a = await f.card('a');
  await f.op('createBoard',{id:'other',title:'Other'});
  const child = (await f.op('createBoard',{id:'child',title:'Child',parentBoardId:'b'})).result;
  await f.op('reference',{itemIds:[child.itemId],boardId:undefined});
  const home = (await readWorkspace(f.config)).homeBoardIds;
  const move = {sourceBoardId:'b',targetBoardId:'other',placementIds:[a,...child.placementIds]};
  const step = await f.op('move',move);
  await f.op('createItem',{boardId:'other',item:{id:'theirs',title:'theirs'}});
  await f.card('agent',900);
  await f.op('createBoard',{id:'agents',title:'Agents'});
  await f.undo(step);
  assert.ok(!(await f.placed(a)).removedAt);
  assert.deepEqual((await f.read('other')).placements.map(p => p.itemId),['theirs']);
  assert.deepEqual((await readWorkspace(f.config)).homeBoardIds,[...home,'agents']);
  const again = await f.op('move',move);
  await f.op('remove',{boardId:'other',placementIds:[again.result.placementIds[0]]});
  await f.refuses(again);
});

test('receipts written by 1.21 and 1.23 in an open tab still undo, also beside newer work',async t => {
  const f = await fixture(t), a = await f.card('a'), b = await f.card('b2',400);
  await f.draw(label('t'));
  await f.place(a,{x:1}); // the first receipt makes the project's signing key
  const board = await f.read();
  const metadata = JSON.parse(await readFile(path.join(f.config.boardsRoot,'.tinka','workspace.json'),'utf8'));
  // The exact bodies those versions sign: the hash covers all cards and the review order.
  const hash = placements => createHash('sha256').update(JSON.stringify({placements,reviewOrder:board.reviewOrder})).digest('hex');
  const sign = boards => { const body = {version:1,workspaceId:metadata.id,boards};
    return {history:{...body,signature:createHmac('sha256',metadata.movementHistoryKey).update(JSON.stringify(body)).digest('hex')}}; };
  const earlier = board.placements.map(p => p.id === a ? {...p,x:-300} : p);
  const side = placements => ({hash:hash(placements),reviewOrder:board.reviewOrder,placements:[{index:0,value:placements[0]}]});
  const moved = sign([{id:'b',before:side(earlier),after:side(board.placements)}]);
  const text = board.decorations[0];
  const typed = sign([{id:'b',decorationIds:['t'],before:{decorations:[{index:0,value:{...text,text:'Earlier'}}]},after:{decorations:[{index:0,value:text}]}}]);
  await f.place(b,{x:450});await f.edit('t',{color:'#112233'});await f.card('agent',900);
  const redo = await f.undo(moved);
  assert.equal((await f.placed(a)).x,-300);
  await f.undo(typed);
  assert.deepEqual([(await f.drawn('t')).text,(await f.drawn('t')).color],['Earlier','#112233']);
  // The answer keeps the old form, with the true hashes, so an older app can check it.
  const now = await f.read(), side2 = redo.history.boards[0].before;
  assert.deepEqual(Object.keys(redo.history),['version','workspaceId','boards','signature']);
  assert.deepEqual(Object.keys(side2),['hash','reviewOrder','placements']);
  assert.equal(redo.history.boards[0].after.hash,createHash('sha256').update(JSON.stringify({placements:now.placements,reviewOrder:now.reviewOrder})).digest('hex'));
});

test('typing saves while an agent recolors the text or adds a line beside it; the same words refuse',async t => {
  const f = await fixture(t);
  await f.draw(label('t'));await f.draw(container('main',['t']));
  const type = {type:'updateDecoration',decorationId:'t',patch:{text:'Person',height:140}};
  const save = await f.guarded(type);
  await f.edit('t',{color:'#112233'});
  await f.op('createDecoration',{decoration:label('agent'),containerId:'main'});
  await f.op('moveContainerMember',{member:{decorationId:'t'},containerId:'main',index:1});
  await save();
  const text = await f.drawn('t');
  assert.deepEqual([text.text,text.color,text.height],['Person','#112233',140]);
  assert.deepEqual((await f.drawn('main')).container.children,['agent','t']);
  const late = await f.guarded({...type,patch:{text:'Person again'}},'late');
  await f.edit('t',{text:'Agent'});
  await assert.rejects(late(),{status:409,code:'GUARDED_PRECONDITION_CHANGED'});
  assert.equal((await f.drawn('t')).text,'Agent');
});

test('a drag saves beside other work; the same card, a new container or a new group refuses',async t => {
  const f = await fixture(t), a = await f.card('a'), b = await f.card('b2',400);
  const conflict = {status:409,code:'GUARDED_PRECONDITION_CHANGED'};
  const drag = {type:'translatePlacements',placementIds:[a],dx:10,dy:10,restack:'drop'};
  const first = await f.guarded(drag,'one');
  await f.place(b,{x:500});await f.card('agent',900);
  await first();
  assert.deepEqual([(await f.placed(a)).x,(await f.placed(b)).x],[10,500]);
  const second = await f.guarded(drag,'two');
  await f.place(a,{x:44});
  await assert.rejects(second(),conflict);
  const third = await f.guarded(drag,'three');
  const {result:{groupId}} = await f.op('groupOccurrences',{placementIds:[a,b]});
  await assert.rejects(third(),conflict);
  await f.op('ungroupOccurrences',{groupId});
  await f.draw(container('main',[]));
  const fourth = await f.guarded(drag,'four');
  await f.op('moveContainerMember',{member:{placementId:a},containerId:'main'});
  await assert.rejects(fourth(),conflict);
  const tidy = await f.guarded({type:'arrangePlacements',placements:[{id:b,x:0,y:0}]},'five');
  await f.place(b,{width:333});
  await assert.rejects(tidy(),conflict);
});

test('a list takes back only what the step did to it',() => {
  assert.deepEqual(mergeList(['a','c','new'],['a','b','c'],['a','c']),['a','b','c','new']);
  assert.deepEqual(mergeList(['new','a','mine'],['a'],['a','mine']),['new','a']);
  assert.deepEqual(mergeList(['b','new','a'],['a','b'],['b','a']),['a','new','b']);
  assert.deepEqual(mergeList(['new'],['a','b'],['b']),['a','new']);
  assert.throws(() => mergeList(['a','c','b'],['a','b','c'],['c','b','a']),refused);
  assert.throws(() => mergeList([],[],['mine'],{strict:true}),refused);
});
