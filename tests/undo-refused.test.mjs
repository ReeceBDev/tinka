import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {applyOperation} from '../lib/workspace.mjs';
import {MovementHistory} from '../public/movement-history.js';

// The page's own undo list against a server that refuses some steps.
function fixture(t, answer) {
  const prior = globalThis.sessionStorage;
  globalThis.sessionStorage = {getItem:() => null,setItem:() => {}};
  t.after(() => { globalThis.sessionStorage = prior; });
  const sent = [], client = {pendingWrites:0,revision:1,async writeRechecked(type,data,recheck,options) {
    sent.push({step:data.history.step,operationId:options.operationId});
    const failure = answer(data.history.step,sent.length);
    if (failure) throw Object.assign(new Error(failure.message || 'No.'),failure);
    return {history:{step:`back-${data.history.step}`},result:{}};
  }};
  const history = new MovementHistory(client,'fixture');
  history.mac = true;
  const step = name => history.record({step:name},{type:'updateDecoration',data:{patch:{text:'x'}}});
  return {history,sent,step,client,names:direction => history.state[direction].map(entry => [entry.history].flat().map(receipt => receipt.step).join('+'))};
}
const clash = {conflict:true,rejected:true,code:'UNDO_REFUSED',message:'It has been changed again since.'};
const race = {conflict:true,rejected:true,code:'WORKSPACE_REVISION_CHANGED',revision:9};

test('a refused undo says which step and steps aside for the one before it',async t => {
  const f = fixture(t,step => step === 'b' && clash);
  ['a','b'].forEach(f.step);
  await assert.rejects(f.history.replay('undo'),error => {
    assert.equal(error.notice,'“Edit text” was not undone, because it has been changed again since. ⌘Z again takes back the step before it.');
    assert.deepEqual(error.refused,{label:'Edit text',direction:'undo'});
    return true;
  });
  assert.deepEqual([f.names('undo'),f.names('redo')],[['a'],[]]);
  await f.history.replay('undo');
  assert.deepEqual([f.names('undo'),f.names('redo')],[[],['back-a']]);
});

test('a refused redo steps aside too, and the last one does not promise another',async t => {
  const f = fixture(t,step => step === 'back-a' && clash);
  f.step('a');
  await f.history.replay('undo');
  await assert.rejects(f.history.replay('redo'),{notice:'“Edit text” was not redone, because it has been changed again since.'});
  assert.deepEqual([f.names('undo'),f.names('redo')],[[],[]]);
});

test('the notice names the keys of this computer, and gives any other reason as its own sentence',async t => {
  const f = fixture(t,step => ({x:clash,'back-b':clash,y:{...clash,message:'Board not found.'}})[step]);
  f.history.mac = false;
  ['a','y','b','c'].forEach(f.step);
  await f.history.replay('undo');
  await f.history.replay('undo');
  await assert.rejects(f.history.replay('redo'),{notice:'“Edit text” was not redone, because it has been changed again since. Ctrl+Shift+Z again brings back the step after it.'});
  await assert.rejects(f.history.replay('undo'),{notice:'“Edit text” was not undone. Board not found. Ctrl+Z again takes back the step before it.'});
});

test('no answer, or a server that is busy, keeps the step for another try',async t => {
  for (const failure of [{message:'Failed to fetch'},{message:'Change failed (500)'},{conflict:true,rejected:true,code:'WORKSPACE_BUSY'},{rejected:true,message:'Workspace changed. Reload before saving.'},race]) {
    const f = fixture(t,() => failure);
    f.history.patience = 50;
    f.step('a');
    await assert.rejects(f.history.replay('undo'),error => !error.refused &&
      error.notice === (failure.code ? '“Edit text” is not undone yet, because something else was being saved. Try ⌘Z again.' : undefined));
    assert.deepEqual(f.names('undo'),['a']);
  }
});

test('undo keeps trying for about a second while others save, as one and the same request',async t => {
  const f = fixture(t,(step,count) => count < 6 && race);
  f.step('a');
  await f.history.replay('undo');
  assert.equal(f.sent.length,6);
  assert.equal(new Set(f.sent.map(entry => entry.operationId)).size,1);
  assert.equal(f.client.revision,9);
  const never = fixture(t,() => race), started = Date.now();
  never.step('a');
  await assert.rejects(never.history.replay('undo'));
  assert.ok(Date.now() - started >= 900 && Date.now() - started < 3000,`${Date.now() - started} ms`);
});

test('one part of a joined step that is refused does not hold back the others',async t => {
  const f = fixture(t,step => step === 'b' && clash);
  await f.history.group('Change three',async () => ['a','b','c'].forEach(f.step));
  await assert.rejects(f.history.replay('undo'),{notice:'“Change three” was undone only in part, because it has been changed again since.'});
  assert.deepEqual([f.names('undo'),f.names('redo')],[[],['back-c+back-a']]);
  await f.history.replay('redo');
  assert.deepEqual(f.sent.slice(-2).map(entry => entry.step),['back-a','back-c']);
});

test('the server marks only a real refusal, so the page can tell it from a busy moment',async t => {
  const root = await mkdtemp(path.join(tmpdir(),'tinka-refused-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  const config = {boardsRoot:path.join(root,'boards')};
  await mkdir(config.boardsRoot);
  const op = (type,args = {}) => applyOperation(config,{type,boardId:'b',...args});
  await applyOperation(config,{type:'createBoard',id:'b',title:'Board'});
  await op('createDecoration',{decoration:{id:'a',type:'text',text:'One',x:0,y:0,width:200,height:100,color:'#63724f'}});
  const {history} = await op('updateDecoration',{decorationId:'a',patch:{text:'Two'}});
  const {revision} = await op('updateDecoration',{decorationId:'a',patch:{text:'Three'}});
  await assert.rejects(op('restoreMovement',{boardId:undefined,history,expectedRevision:revision - 1}),{code:'WORKSPACE_REVISION_CHANGED'});
  await assert.rejects(op('restoreMovement',{boardId:undefined,history,expectedRevision:revision}),{code:'UNDO_REFUSED',status:409});
  await assert.rejects(op('restoreMovement',{boardId:undefined,history:{...history,version:2}}),{code:'UNDO_REFUSED',status:400});
});
