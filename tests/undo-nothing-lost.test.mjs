import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {applyFileImport,applyOperation,getBoardSnapshot,readWorkspace} from '../lib/workspace.mjs';
import {workspaceRoot} from '../lib/store.mjs';
import {MovementHistory} from '../public/movement-history.js';
import {resolveLine} from '../public/whiteboard-geometry.js';

// What an undo or redo could take away without anyone noticing: somebody's words, a newer
// Tinka's settings, the place of an arrow, or the way back after a lost answer.
const box = {width:200,height:100};
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a1xkAAAAASUVORK5CYII=','base64');
const label = (id,more={}) => ({id,type:'text',text:id,x:0,y:0,...box,color:'#63724f',...more});
const changed = {status:409,code:'UNDO_REFUSED',message:'It has been changed again since.'};

async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(),'tinka-lost-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  const config = {boardsRoot:path.join(root,'boards')};
  await mkdir(config.boardsRoot);
  const op = (type,args={}) => applyOperation(config,JSON.parse(JSON.stringify({type,boardId:'b',...args})));
  await op('createBoard',{id:'b',title:'Board'});
  const card = async (id,x=0,y=0) => (await op('createItem',{item:{id,title:id},placement:{x,y,...box}})).result.placementIds[0];
  const read = (id='b') => getBoardSnapshot(config,id);
  const file = path.join(workspaceRoot(config),'boards/b.json');
  const byHand = async change => { const board = JSON.parse(await readFile(file,'utf8')); change(board); await writeFile(file,JSON.stringify(board,null,2)+'\n'); };
  const undo = step => op('restoreMovement',{boardId:undefined,history:step.history});
  const refuses = async (step,why = changed) => {
    const before = await readWorkspace(config);
    await assert.rejects(undo(step),why);
    assert.deepEqual(await readWorkspace(config),before);
  };
  const shows = async (item,id='b') => (await read(id)).placements.some(p => p.itemId === item && !p.removedAt && !p.deletedAt);
  const paste = async (id,items = {}) => { // a pasted card is a new item
    const {placements} = await read(), space = await readWorkspace(config);
    const all = Object.fromEntries(space.items.map(item => [item.id,item])), boards = Object.fromEntries(space.boards.map(board => [board.id,board]));
    const item = all[id], child = boards[item.childBoardId];
    return op('pastePlacements',{boardId:undefined,targetBoardId:'b',targetPosition:{x:900,y:0},clipboard:{version:1,workspaceId:space.workspaceId,
      items:{[id]:item},boards:child ? {[child.id]:child} : {},placements:placements.filter(p => p.itemId === id && !p.removedAt),...items}});
  };
  return {config,root,op,card,read,byHand,undo,refuses,shows,paste,
    write:(itemId,patch = {description:'The agent’s words'}) => op('updateItem',{boardId:undefined,itemId,patch})};
}

test('a name a newer Tinka gave a group is not undone away with the group',async t => {
  for (const how of ['group','copy','drawn thing in it','member added']) {
    const f = await fixture(t);
    for (const [index,id] of ['a','c','d'].entries()) await f.op('createDecoration',{decoration:label(id,{x:index*300})});
    let step = await f.op('groupOccurrences',{placementIds:[],decorationIds:['a','c']});
    if (how === 'copy') step = await f.op('duplicateOccurrences',{placementIds:[],decorationIds:['a','c'],dx:0,dy:300});
    if (how === 'drawn thing in it') {
      step = await f.op('createDecoration',{decoration:label('mine',{x:900})});
      await f.byHand(board => board.groups.push({id:'theirs',placementIds:[],decorationIds:['mine','d'],name:'Named'}));
    } else await f.byHand(board => { const group = board.groups.at(-1); if (how === 'member added') group.decorationIds.push('d'); else group.name = 'Named'; });
    await f.refuses(step);
  }
});

test('undo of a group step keeps a later name, and never ends a named group',async t => {
  const f = await fixture(t);
  for (const [index,id] of ['a','c','d'].entries()) await f.op('createDecoration',{decoration:label(id,{x:index*300})});
  await f.op('groupOccurrences',{placementIds:[],decorationIds:['a','c','d']});
  const step = await f.op('removeDecoration',{decorationId:'d'});
  await f.byHand(board => { board.groups[0].name = 'Named'; });
  await assert.rejects(f.undo(step),{code:'UNDO_REFUSED'});
  assert.equal((await f.read()).groups[0].name,'Named');
});

test('an arrow that comes back to a thing that is gone stays where it was',async t => {
  for (const kind of ['card','text']) for (const how of ['deleted','pointed elsewhere','deleted together']) {
    if (kind === 'text' && how === 'deleted together') continue;
    const f = await fixture(t);
    const target = kind === 'card' ? {placementId:await f.card('one',700,700)} : {decorationId:'old'};
    if (kind === 'text') await f.op('createDecoration',{decoration:label('old',{x:700,y:700})});
    await f.op('createDecoration',{decoration:label('other',{x:1500})});
    await f.op('createDecoration',{decoration:{id:'line',type:'line',x:0,y:0,width:10,height:10,text:'words',color:'#63724f',from:{x:0,y:0},to:{...target,side:'left'}}});
    const step = how === 'deleted' ? await f.op('removeDecoration',{decorationId:'line'})
      : how === 'deleted together' ? await f.op('remove',{placementIds:[target.placementId],decorationIds:['line']})
      : await f.op('updateDecoration',{decorationId:'line',patch:{to:{decorationId:'other',side:'left'}}});
    if (kind === 'card') await f.op('deleteItem',{boardId:undefined,itemIds:['one']}); else await f.op('removeDecoration',{decorationId:'old'});
    const undone = await f.undo(step), board = await f.read(), line = board.decorations.find(entry => entry.id === 'line');
    const {to} = resolveLine(line,board);
    assert.deepEqual([to.x,to.y],[700,750],`${kind}, ${how}`);
    await f.undo(undone); // and redo still works
  }
});

test('words written in a card a step made keep it on the board',async t => {
  const f = await fixture(t);
  await f.card('one');
  const pasted = await f.paste('one'), copy = pasted.result.itemIds[0];
  await f.write(copy);
  await f.refuses(pasted);
  assert.ok(await f.shows(copy));
  // A star is not words.
  const second = await f.paste('one');
  await f.op('review',{boardId:undefined,itemId:second.result.itemIds[0],patch:{star:true}});
  const undone = await f.undo(second);
  // The redo of a removal takes the card away again, so it asks the same question.
  const redone = await f.undo(undone);
  await f.write(second.result.itemIds[0]);
  await f.refuses(redone);
  const placement = (await f.read()).placements.find(p => p.itemId === 'one' && !p.removedAt).id;
  const back = await f.undo(await f.op('remove',{placementIds:[placement]}));
  await f.write('one');
  await f.refuses(back);
});

test('a note or a comment on a card a step made keeps it, unless the same card stands elsewhere',async t => {
  const agent = {id:'agent-1',label:'Agent',kind:'agent'}, person = {id:'person-1',label:'Person',kind:'human'};
  const note = {status:409,code:'UNDO_REFUSED',message:'Somebody has written a note on it since.'}, comment = {...note,message:'Somebody has written a comment on it since.'};
  const f = await fixture(t), original = await f.card('one');
  const review = (itemId,text) => f.op('review',{boardId:undefined,itemId,patch:{note:text}});
  const say = (itemId,more = {}) => f.op('addComment',{itemId,author:agent,body:'Look here',...more});
  const pasted = await f.paste('one'), copy = pasted.result.itemIds[0];
  await review(copy,'A note');
  await f.refuses(pasted,note);
  await review(copy,'');
  const {result:{threadId}} = await say(copy);
  await f.refuses(pasted,comment);
  // Deleting the comment, or only setting its status, leaves no new words.
  await f.op('deleteComment',{boardId:undefined,threadId,messageId:threadId,actor:agent});
  const undone = await f.undo(pasted);
  // What was there before the redo is not new; a reply to it is.
  const old = await f.paste('one'), {result:{threadId:earlier}} = await say(old.result.itemIds[0],{author:person});
  const placement = old.result.placementIds[0], back = await f.undo(await f.op('remove',{placementIds:[placement]}));
  await f.op('setCommentStatus',{boardId:undefined,threadId:earlier,status:'addressed',actor:agent});
  const again = await f.undo(await f.undo(back));
  await f.op('replyComment',{boardId:undefined,threadId:earlier,author:agent,body:'Done'});
  await f.refuses(again,comment);
  assert.ok(undone.history);
  // The same card twice: its words are still in sight, so the copy may go.
  const twice = await f.op('duplicateOccurrences',{placementIds:[original],decorationIds:[],dx:300,dy:0});
  await review('one','A note');
  await say('one');
  await f.undo(twice);
  assert.ok(await f.shows('one'));
});

test('words written on a pasted board, or in an imported file’s card, keep them too',async t => {
  const f = await fixture(t);
  const made = await f.op('createBoard',{boardId:undefined,id:'child',title:'Child',parentBoardId:'b'});
  assert.ok(made.result.placementIds?.length);
  const owner = (await readWorkspace(f.config)).boards.find(board => board.id === 'child').ownerItemId;
  const pasted = await f.paste(owner), space = await readWorkspace(f.config);
  const copy = space.items.find(item => item.id === pasted.result.itemIds[0]).childBoardId;
  await f.op('createDecoration',{boardId:copy,decoration:label('agent')});
  await f.refuses(pasted);
  await f.op('removeDecoration',{boardId:copy,decorationId:'agent'});
  await f.op('addComment',{boardId:copy,author:{id:'agent-1',label:'Agent',kind:'agent'},body:'On the board itself'});
  await f.refuses(pasted,{status:409,message:'Somebody has written a comment on it since.'});
  const imported = await applyFileImport(f.config,{workspaceId:space.workspaceId,operationId:'import-1',expectedRevision:(await readWorkspace(f.config)).revision,targetBoardId:'b',targetPosition:{x:0,y:900},
    placements:[{x:0,y:0,...box}]},[{name:'photo.png',bytes:png}]);
  await f.write(imported.result.itemIds[0],{title:'The agent’s title'});
  await f.refuses(imported);
});

test('a copy may go while the same card stands somewhere else in sight',async t => {
  // where: what happened to the original after the copy was placed. goes: may the copy be undone?
  const cases = {
    'still there':[async () => {},true],
    'removed from its board':[(f,p) => f.op('remove',{placementIds:[p]}),false],
    'archived':[(f,p) => f.op('archive',{placementIds:[p],archived:true}),false],
    'moved to another board':[(f,p) => f.op('move',{boardId:undefined,sourceBoardId:'b',targetBoardId:'c',placementIds:[p]}),true],
    'moved to a board that is deleted':[async (f,p) => {
      await f.op('move',{boardId:undefined,sourceBoardId:'b',targetBoardId:'c',placementIds:[p]});
      await f.op('deleteItem',{boardId:undefined,itemIds:[(await readWorkspace(f.config)).boards.find(board => board.id === 'c').ownerItemId]});
    },false],
  };
  for (const [where,[happen,goes]] of Object.entries(cases)) {
    const f = await fixture(t), original = await f.card('one');
    await f.op('createBoard',{boardId:undefined,id:'c',title:'C'});
    const step = await f.op('duplicateOccurrences',{placementIds:[original],decorationIds:[],dx:300,dy:0});
    await happen(f,original);
    await f.write('one');
    if (goes) await f.undo(step); else await f.refuses(step);
    assert.equal(await f.shows('one'),!goes || where === 'still there',where);
  }
});

test('a card on the board of the step, or a board on Home, is in sight',async t => {
  const f = await fixture(t), write = (itemId,text) => f.op('updateItem',{boardId:undefined,itemId,patch:{description:text}});
  await f.op('createBoard',{boardId:undefined,id:'c',title:'C'});
  await f.op('createBoard',{boardId:undefined,id:'k',title:'K'});
  // The card comes back to a board that is not on Home, where the person is standing.
  await f.op('updateWorkspace',{boardId:undefined,patch:{homeBoardIds:['c','k']}});
  const moved = await f.op('move',{boardId:undefined,sourceBoardId:'b',targetBoardId:'c',placementIds:[await f.card('one')]});
  await write('one','Agent');
  await f.undo(moved);
  assert.ok(await f.shows('one'));
  // The copy of a board's card goes; the board still stands on Home itself.
  const {ownerItemId} = (await readWorkspace(f.config)).boards.find(board => board.id === 'k');
  await f.op('reference',{boardId:undefined,itemIds:[ownerItemId],targetBoardId:'b'});
  const first = (await f.read()).placements.find(entry => entry.itemId === ownerItemId).id;
  const placed = await f.op('duplicateOccurrences',{placementIds:[first],decorationIds:[],dx:300,dy:0});
  await f.op('createDecoration',{boardId:'k',decoration:label('agent')});
  await f.op('remove',{placementIds:[first]});
  await f.undo(placed);
  assert.equal(await f.shows(ownerItemId),false);
});

test('a card moved between boards comes back although an agent deleted its arrow',async t => {
  const f = await fixture(t), one = await f.card('one',700,700);
  await f.op('createBoard',{boardId:undefined,id:'c',title:'C'});
  await f.op('createDecoration',{decoration:{id:'line',type:'line',x:0,y:0,width:10,height:10,text:'',color:'#63724f',from:{x:0,y:0},to:{placementId:one,side:'left'}}});
  const step = await f.op('move',{boardId:undefined,sourceBoardId:'b',targetBoardId:'c',placementIds:[one]});
  await f.op('removeDecoration',{decorationId:'line'});
  await f.undo(step);
  assert.deepEqual([await f.shows('one'),await f.shows('one','c'),(await f.read()).decorations.length],[true,false,0]);
});

test('a refusal gives a reason for people, not a rule of the checks',async t => {
  const f = await fixture(t);
  for (const [index,id] of ['a','c','d'].entries()) await f.op('createDecoration',{decoration:label(id,{x:index*300})});
  const {result:{groupId},...grouped} = await f.op('groupOccurrences',{placementIds:[],decorationIds:['a','c']});
  const ungrouped = await f.op('ungroupOccurrences',{groupId});
  assert.ok(grouped.history);
  await f.op('groupOccurrences',{placementIds:[],decorationIds:['a','d']});
  await f.refuses(ungrouped);
});

// The page's list against the real store. `lose` drops that many-th answer from now.
async function page(t) {
  const f = await fixture(t), saved = new Map(), prior = globalThis.sessionStorage;
  globalThis.sessionStorage = {getItem:key => saved.get(key) ?? null,setItem:(key,value) => saved.set(key,value)};
  t.after(() => { globalThis.sessionStorage = prior; });
  const net = {lose:0,fail:null};
  const client = {pendingWrites:0,revision:1,async writeRechecked(type,data,recheck,options) {
    let answer;
    if (net.fail) throw Object.assign(new Error('Saved in between.'),{conflict:true,rejected:true,...net.fail});
    try { answer = await applyOperation(f.config,{type,...data,operationId:options.operationId}); }
    catch (error) { throw Object.assign(new Error(error.message),{conflict:error.status === 409,rejected:true,code:error.code,revision:error.revision}); }
    if (net.lose && !--net.lose) throw new Error('Failed to fetch');
    return answer;
  }};
  const open = () => new MovementHistory(client,'lost');
  const move = async (history,id,x) => history.record((await f.op('updateDecoration',{decorationId:id,patch:{x}})).history,{type:'updateDecoration',data:{patch:{x}}});
  for (const id of ['a','c','e']) await f.op('createDecoration',{decoration:label(id)});
  const at = async () => (await f.read()).decorations.map(entry => entry.x);
  return {...f,net,open,move,at};
}

test('an undo or redo whose answer got lost is found out by the next try, also after a reload',async t => {
  for (const reload of [false,true]) {
    const f = await page(t);
    let history = f.open();
    await f.move(history,'a',50);
    for (const [direction,there,back] of [['undo',0,'redo'],['redo',50,'undo']]) {
      f.net.lose = 1;
      await assert.rejects(history.replay(direction),error => !error.refused && !error.notice);
      if (reload) history = f.open();
      assert.ok(await history.replay(direction),direction);
      assert.deepEqual(await f.at(),[there,0,0]);
      assert.equal(history.available(back),true,`${back} is still there`);
    }
  }
});

test('each part of a joined step may lose its answer, and one redo still brings all back',async t => {
  for (const reload of [false,true]) for (const lost of [1,2,3]) {
    const f = await page(t);
    let history = f.open();
    await history.group('Change three',async () => { for (const id of ['a','c','e']) await f.move(history,id,70); });
    for (const [direction,x] of [['undo',0],['redo',70]]) {
      f.net.lose = lost;
      await assert.rejects(history.replay(direction),/Failed to fetch/);
      if (reload) history = f.open();
      await history.replay(direction);
      assert.deepEqual(await f.at(),[x,x,x],`${direction}, answer ${lost}, reload ${reload}`);
      assert.equal(history.available(direction),false);
    }
  }
});

test('after a lost answer somebody else’s later change stays, and redo says so',async t => {
  const f = await page(t), history = f.open();
  await f.move(history,'a',50);
  f.net.lose = 1;
  await assert.rejects(history.replay('undo'));
  await f.op('updateDecoration',{decorationId:'a',patch:{x:33}});
  assert.ok(await history.replay('undo'),'it was undone');
  assert.deepEqual(await f.at(),[33,0,0]);
  await assert.rejects(history.replay('redo'),{notice:'“Move or resize” was not redone, because it has been changed again since.'});
  assert.deepEqual(await f.at(),[33,0,0]);
});

test('a broken connection is only blamed when an answer was really lost',async t => {
  const refused = {notice:'“Move or resize” was not undone, because it has been changed again since.'};
  for (const code of ['WORKSPACE_REVISION_CHANGED','WORKSPACE_BUSY']) for (const lost of [false,true]) {
    const f = await page(t), history = f.open();
    history.mac = true; history.patience = 60;
    await f.move(history,'a',50);
    // The step was not carried out: the request itself got lost, not only its answer.
    if (lost) { f.net.fail = {conflict:false,rejected:false}; await assert.rejects(history.replay('undo')); }
    f.net.fail = {code,revision:(await readWorkspace(f.config)).revision};
    await assert.rejects(history.replay('undo'),{notice:'“Move or resize” is not undone yet, because something else was being saved. Try ⌘Z again.'});
    f.net.fail = null;
    await f.op('updateDecoration',{decorationId:'a',patch:{x:70}});
    await assert.rejects(history.replay('undo'),refused,`${code}, ${lost ? 'after a lost request' : 'nothing lost'}`);
  }
});

test('the page gives a note as the true reason',async t => {
  const f = await page(t), history = f.open();
  await f.card('one');
  history.record((await f.paste('one')).history,{type:'pastePlacements',data:{clipboard:{placements:[1]}}});
  await f.op('review',{boardId:undefined,itemId:(await f.read()).placements.at(-1).itemId,patch:{note:'Mine'}});
  await assert.rejects(history.replay('undo'),{notice:'“Paste item” was not undone, because somebody has written a note on it since.'});
});

test('when the server has forgotten the lost request, the page does not claim to know',async t => {
  const f = await page(t), history = f.open();
  await f.move(history,'a',50);
  f.net.lose = 1;
  await assert.rejects(history.replay('undo'));
  for (let index = 0; index < 64; index++) await f.op('updateDecoration',{decorationId:'c',patch:{x:index},operationId:`agent-${index}`});
  await assert.rejects(history.replay('undo'),{notice:'The connection broke off, so it is not certain whether “Move or resize” was undone. Look at the board.'});
});
