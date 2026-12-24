import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {applyOperation,readWorkspace} from '../lib/workspace.mjs';

// Random steps by a person who undoes and redoes, and an agent who never does. The test
// keeps its own list of what the agent wrote last, field by field. After every undo and
// redo each of those must still be there, and what the person took back must be back.
// Same seed, same run: node --test tests/undo-two-writers.test.mjs (SEED, STEPS to vary).
const SEEDS = process.env.SEED ? [Number(process.env.SEED)] : [1,2,3,4];
const STEPS = Number(process.env.STEPS) || 160;

function random(seed) {
  return () => { seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15,1 | seed);
    t = t + Math.imul(t ^ t >>> 7,61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}
const clone = value => structuredClone(value);
const childKey = child => typeof child === 'string' ? `d:${child}` : `p:${child.placementId}`;

// Everything on the board as key -> fields, with the container a thing stands in.
function view(board) {
  const things = new Map(), parents = new Map();
  for (const d of board.decorations) for (const child of d.container?.children || []) parents.set(childKey(child),d.id);
  for (const [kind,list] of [['p',board.placements.filter(p => !p.removedAt && !p.deletedAt)],['d',board.decorations]])
    for (const value of list) things.set(`${kind}:${value.id}`,{...value,parent:parents.get(`${kind}:${value.id}`) || null});
  return things;
}

async function run(t, seed) {
  const root = await mkdtemp(path.join(tmpdir(),'tinka-two-writers-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  const config = {boardsRoot:path.join(root,'boards')};
  await mkdir(config.boardsRoot);
  const op = (type,args = {}) => applyOperation(config,{type,boardId:'b',...args});
  const board = async () => (await readWorkspace(config)).boards.find(entry => entry.id === 'b');
  await op('createBoard',{id:'b',title:'Board'});
  const next = random(seed), below = n => Math.floor(next() * n), pick = list => list[below(list.length)];
  const agents = new Map();      // key -> {field: value the agent wrote last}
  const undo = [], redo = [];
  const count = {steps:0,undone:0,redone:0,refused:0,beside:0};
  let serial = 0;

  // One random action. `wrote` lists the fields it sets on purpose, per thing.
  async function act(things) {
    const all = [...things.entries()], loose = all.filter(([,v]) => !v.parent && v.type !== 'line');
    const containers = all.filter(([,v]) => v.container), contents = all.filter(([,v]) => !v.container && v.type !== 'line');
    const target = key => key.startsWith('p:') ? {placementIds:[key.slice(2)],decorationIds:[]} : {placementIds:[],decorationIds:[key.slice(2)]};
    const member = key => key.startsWith('p:') ? {placementId:key.slice(2)} : {decorationId:key.slice(2)};
    const at = () => ({x:below(3000),y:below(3000)});
    const id = `t${++serial}`, base = {id,...at(),width:200,height:100,color:'#63724f'};
    const texts = all.filter(([,v]) => v.type === 'text');
    const kind = all.length < 8 ? pick(['text','card','box']) :
      pick(['text','card','box','arrow','move','move','move','words','words','color','size','delete','enter','enter','leave','front','group']);
    if (kind === 'text') return [await op('createDecoration',{decoration:{...base,type:'text',text:id}}),new Map([[`d:${id}`,null]])];
    if (kind === 'card') { const made = await op('createItem',{item:{title:id},placement:{...at(),width:200,height:100}});
      return [made,new Map([[`p:${made.result.placementIds[0]}`,null]])]; }
    if (kind === 'box') {
      const children = contents.filter(([key,v]) => !v.parent && key.startsWith('d:')).slice(0,below(3)).map(([key]) => key.slice(2));
      const {x,y} = base;
      try { return [await op('createDecoration',{decoration:{...base,type:'region',text:'',container:{layout:pick(['vertical','grid']),children}}}),
        new Map([[`d:${id}`,null],...children.map(child => [`d:${child}`,['parent','x','y']])])]; } catch (error) { if (error.status !== 400) throw error; return null; }
    }
    if (kind === 'arrow') { const [a,b] = [pick(loose),pick(loose)]; if (!a || !b || a === b) return null;
      const end = (key,side) => key.startsWith('p:') ? {placementId:key.slice(2),side} : {decorationId:key.slice(2),side};
      return [await op('createDecoration',{decoration:{...base,type:'line',text:id,from:end(a[0],'right'),to:end(b[0],'left')}}),new Map([[`d:${id}`,null]])]; }
    if (kind === 'move' && loose.length) { const chosen = [...new Set([pick(loose)[0],pick(loose)[0]])];
      return [await op('translatePlacements',{placementIds:chosen.filter(k => k[0] === 'p').map(k => k.slice(2)),decorationIds:chosen.filter(k => k[0] === 'd').map(k => k.slice(2)),
        dx:1 + below(400),dy:1 + below(400),...(below(2) ? {restack:'drop'} : {})}),new Map(chosen.map(key => [key,['x','y']]))]; }
    if (kind === 'words' && texts.length) { const [key] = pick(texts);
      return [await op('updateDecoration',{decorationId:key.slice(2),patch:{text:`words ${id}`,height:60 + below(200)}}),new Map([[key,['text','height']]])]; }
    if (kind === 'color' && texts.length) { const [key] = pick(texts);
      return [await op('updateDecoration',{decorationId:key.slice(2),patch:{color:`#${(0x100000 + serial).toString(16)}`}}),new Map([[key,['color']]])]; }
    if (kind === 'size') { const [key] = pick(contents), patch = {width:80 + below(400)};
      return [key[0] === 'p' ? await op('updatePlacement',{placementId:key.slice(2),patch}) : await op('updateDecoration',{decorationId:key.slice(2),patch}),new Map([[key,['width']]])]; }
    if (kind === 'delete') { const [key,value] = pick(all);
      return [await op('remove',target(key)),new Map([[key,'gone'],...(value.container?.children || []).map(child => [childKey(child),['parent']])])]; }
    if (kind === 'enter' && containers.length && contents.length) { const [key] = pick(contents), [into] = pick(containers);
      try { return [await op('moveContainerMember',{member:member(key),containerId:into.slice(2)}),new Map([[key,['parent','x','y']]])]; } catch (error) { if (error.status !== 409) throw error; return null; } }
    if (kind === 'leave') { const inside = contents.filter(([,v]) => v.parent); if (!inside.length) return null; const [key] = pick(inside);
      return [await op('moveContainerMember',{member:member(key),containerId:null,...at()}),new Map([[key,['parent','x','y']]])]; }
    if (kind === 'front') return [await op('restackOccurrences',{...target(pick(all)[0]),to:pick(['front','back'])}),new Map()];
    if (kind === 'group' && loose.length > 1) { const chosen = [...new Set([pick(loose)[0],pick(loose)[0]])]; if (chosen.length < 2) return null;
      return [await op('groupOccurrences',{placementIds:chosen.filter(k => k[0] === 'p').map(k => k.slice(2)),decorationIds:chosen.filter(k => k[0] === 'd').map(k => k.slice(2))}),new Map()]; }
    return null;
  }

  // A place inside a container is the container's, so only the membership is compared.
  const missing = things => { for (const [key,fields] of agents) {
    const now = things.get(key);
    if (fields === 'gone') { if (now) return `${key} came back`; continue; }
    if (!now) return `${key} is gone`;
    for (const [field,value] of Object.entries(fields)) {
      if (['x','y'].includes(field) && now.parent && !fields.parent) return `${key} was pulled into ${now.parent}`;
      if (['x','y'].includes(field) && now.parent || ['width','height'].includes(field) && now.container) continue;
      if (now[field] !== value) return `${key} ${field}: ${value} became ${now[field]}`;
    }
  } };

  for (let index = 0; index < STEPS; index++) {
    const start = await board(), things = view(start), roll = next(), label = `seed ${seed}, step ${index}`;
    if (roll < .3 && (undo.length || redo.length)) {
      const back = redo.length && (!undo.length || next() < .35), step = (back ? redo : undo).pop();
      let answer;
      try { answer = await op('restoreMovement',{history:step.history}); }
      catch (error) {
        assert.equal(error.status,409,`${label}: ${error.stack}`);
        assert.deepEqual(await board(),start,`${label}: a refusal changed the board`);
        assert.ok(step.agentSince,`${label}: refused although the agent did nothing since: ${error.message}`);
        count.refused++; continue;
      }
      const after = view(await board());
      count[back ? 'redone' : 'undone']++; if (step.agentSince) count.beside++;
      // What the agent had when the person overruled it counts again once that is undone.
      if (!back) for (const [key,saved] of step.overruled) if (!agents.has(key)) agents.set(key,clone(saved));
        else if (agents.get(key) !== 'gone' && saved !== 'gone') agents.set(key,{...clone(saved),...agents.get(key)});
      if (back) for (const [key,saved] of step.overruled) { const now = agents.get(key); if (!now || now === 'gone') continue;
        if (step.wrote.get(key) === 'gone') agents.delete(key);
        else for (const field of Object.keys(saved)) if (step.wrote.get(key)?.includes(field)) delete now[field]; }
      assert.equal(missing(after),undefined,`${label}: ${back ? 'redo' : 'undo'} of ${step.name} lost the agent's work`);
      const goal = back ? step.after : step.before;
      for (const [key,fields] of step.wrote) {
        const now = after.get(key), then = goal.get(key);
        if (agents.get(key) === 'gone') continue;
        assert.equal(!!now,!!then,`${label}: ${key} ${then ? 'did not come back' : 'stayed'}`);
        if (now && Array.isArray(fields)) for (const field of fields) if (!(['x','y'].includes(field) && (now.parent || then.parent)))
          assert.deepEqual(now[field],then[field],`${label}: ${key} ${field} was not put back`);
      }
      (back ? undo : redo).push({...step,history:answer.history,agentSince:false});
      continue;
    }
    const person = roll < .65, done = await act(things);
    if (!done) continue;
    count.steps++;
    const [response,wrote] = done, after = view(await board());
    if (person) {
      const overruled = new Map();
      for (const [key,fields] of wrote) { const saved = agents.get(key); if (!saved || saved === 'gone' || !fields) continue;
        overruled.set(key,clone(saved)); if (fields === 'gone') agents.delete(key); else for (const field of fields) delete saved[field]; }
      if (!response.history) continue;
      undo.push({history:response.history,name:JSON.stringify([...wrote]),wrote,overruled,before:things,after,agentSince:false});
      redo.length = 0;
    } else {
      for (const step of [...undo,...redo]) step.agentSince = true;
      for (const [key,fields] of wrote) {
        if (fields === 'gone') { agents.set(key,'gone'); continue; }
        const now = after.get(key), then = things.get(key) || {}, saved = agents.get(key) || {};
        // Writing what is already there is no work to lose, and inside a container a
        // thing has no place of its own.
        for (const field of fields || ['x','y','width','height','text','color','parent']) if (now[field] !== undefined && now[field] !== then[field]) saved[field] = now[field];
        if (now.parent) { delete saved.x; delete saved.y; }
        agents.set(key,saved);
      }
    }
  }
  return count;
}

// Side by side, because most of the time is spent waiting for the disk.
test("two writers: undo and redo never lose the agent's work",{concurrency:true},async t => {
  await Promise.all(SEEDS.map(seed => t.test(`seed ${seed}`,async t => {
    const count = await run(t,seed);
    t.diagnostic(JSON.stringify(count));
    if (!process.env.STEPS) assert.ok(count.beside >= 10 && count.beside > count.refused,`most undos beside the agent go through: ${JSON.stringify(count)}`);
  })));
});
