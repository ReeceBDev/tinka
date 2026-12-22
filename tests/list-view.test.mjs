// The Navigator's list: places, words, filters and pages. Defaults of the older search stay.
import test from 'node:test';
import assert from 'node:assert/strict';
import {copyFile,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {main} from '../cli.mjs';
import {loadConfig} from '../lib/config.mjs';
import {listen,closeAppServer} from '../server.mjs';
import {applyOperation} from '../lib/workspace.mjs';
import {searchWorkspace} from '../lib/discovery.mjs';
import {workspaceRoot} from '../lib/store.mjs';
import {listWorkspace,searchTerms} from '../lib/recent.mjs';
import {callTool} from '../lib/tools.mjs';

async function fixture(t){
  const root=await mkdtemp(path.join(os.tmpdir(),'tinka-list-'));const configPath=path.join(root,'config.json');
  await main(['init','--config',configPath,'--boards',path.join(root,'boards'),'--label','List']);const config=await loadConfig(configPath);
  const op=async(type,data)=>{await new Promise(resolve=>setTimeout(resolve,3));return applyOperation(config,{type,...data});};
  const item=(boardId,id,title,description='')=>op('createItem',{boardId,item:{id,title,description,content:{kind:'note',text:'body'}}});
  await op('createBoard',{id:'canvas',title:'Canvas studies'});await op('createBoard',{id:'live',title:'Live Markdown',parentBoardId:'canvas'});
  await item('canvas','map','Map & tools visibility');await item('canvas','dots','Dots or plain','Used by the reader');
  await item('live','reader','Reader fit','Version 0.6.1 of C++ notes');await item('live','ab','Plan A / B','Résumé of both');
  await op('createDecoration',{boardId:'live',decoration:{id:'words',type:'text',text:'First line\nThe width is 2.06 here',x:0,y:0}});
  await op('createBoard',{id:'twin',title:'Tree name'});const owner=(await op('createItem',{boardId:'canvas',item:{id:'loose',title:'Loose'}})).result;
  const ids=async(query,extra={})=>(await listWorkspace(config,{view:'list',query,limit:100,...extra})).results.map(row=>row.id);
  t.after(()=>rm(root,{recursive:true,force:true}));
  return {root,config,op,item,ids,owner};
}

test('every word matches in any order; signs keep their meaning; a place never matches alone',async t=>{
  const f=await fixture(t);
  assert.deepEqual(await f.ids('markdown live'),['live']);assert.deepEqual(await f.ids('tools map'),['map']);
  assert.deepEqual(await f.ids('C++'),['reader']);assert.deepEqual(await f.ids('0.6.1'),['reader']);assert.deepEqual(await f.ids('A / B'),['ab']);assert.deepEqual(await f.ids('resume'),['ab']);
  assert.deepEqual(await f.ids('canvas'),['canvas'],'not everything on it');assert.deepEqual(await f.ids('canvas dots'),['dots']);
  assert.deepEqual(await f.ids('reader'),['reader','dots'],'a name before a mention');
  const drawn=(await listWorkspace(f.config,{view:'list',query:'width 2.06'})).results;
  assert.deepEqual(drawn.map(row=>[row.id,row.match]),[['live',{name:false,in:'drawn',text:'The width is 2.06 here',decorationId:'words'}]]);
  assert.deepEqual(searchTerms('  Map & Tools, '),['map','tools']);assert.deepEqual(searchTerms('A / B'),['a / b']);assert.deepEqual(searchTerms('drag-and-drop'),['drag','and','drop']);assert.deepEqual(searchTerms('/'),['/']);
  const none=await listWorkspace(f.config,{view:'list',query:'reader zebra'});assert.equal(none.total,0);assert.deepEqual(none.words,[{word:'reader',count:2},{word:'zebra',count:0}]);
  assert.deepEqual((await listWorkspace(f.config,{view:'list',query:'zebra 19'})).words,[{word:'zebra',count:0}],'a day number alone is no suggestion');
  // A board and its card can carry different names; either finds the one row.
  await f.op('createItem',{boardId:'canvas',item:{id:'card',title:'Card name'}});await f.op('createBoard',{id:'made',title:'Tree title',itemId:'card',parentBoardId:'canvas'});
  assert.deepEqual(await f.ids('tree title'),['made']);assert.deepEqual(await f.ids('card name'),['made']);
});

test('filters carry counts, rows know this board, and pages are bound to the revision',async t=>{
  const f=await fixture(t);
  const here=await listWorkspace(f.config,{view:'list',kind:'here',boardId:'canvas',limit:100});
  assert.deepEqual(here.results.map(row=>row.id),['loose','live','dots','map']);assert.deepEqual(here.counts,{all:9-1,boards:3,items:5,here:4});
  const live=here.results.find(row=>row.id==='live');assert.equal(live.drawnCount,1);assert.equal(live.itemCount,2);assert.equal(live.preview.kind,'board');assert.deepEqual(live.preview.tiles.map(tile=>tile.itemId).sort(),['ab','reader']);assert.equal(live.place.boardId,'canvas');assert.ok(live.place.placementId);
  assert.deepEqual((await listWorkspace(f.config,{view:'list',kind:'boards',sort:'title'})).results.map(row=>row.title),['Canvas studies','Live Markdown','Tree name']);
  const page=await listWorkspace(f.config,{view:'list',limit:3});assert.equal(page.results.length,3);
  const next=await listWorkspace(f.config,{view:'list',limit:3,cursor:page.nextCursor});assert.ok(!next.results.some(row=>page.results.find(seen=>seen.id===row.id)));
  const since=page.results[1].changed.at;assert.ok((await listWorkspace(f.config,{view:'list',changedAfter:since})).results.every(row=>row.changed.at>=since));
  await f.op('archiveItem',{itemIds:['map'],archived:true});assert.deepEqual(await f.ids('tools map'),[]);
  await assert.rejects(listWorkspace(f.config,{view:'list',limit:3,cursor:page.nextCursor}),error=>error.status===409);
  for(const bad of [{kind:'here'},{group:'item'},{fields:['title']},{sort:'updatedAt'},{group:'board',query:'x'},{limit:0},{changedAfter:'soon'}])await assert.rejects(listWorkspace(f.config,{view:'list',...bad}),error=>error.status===400,JSON.stringify(bad));
  await assert.rejects(listWorkspace(f.config,{view:'list',boardId:'nope'}),error=>error.status===404);
});

test('the older search keeps its matching, order and options',async t=>{
  const f=await fixture(t);
  assert.equal((await searchWorkspace(f.config,{query:'markdown live'})).total,0,'still a phrase');
  assert.deepEqual((await searchWorkspace(f.config,{query:'width'})).results,[]);
  const recent=(await searchWorkspace(f.config,{limit:100})).results;assert.deepEqual(recent.map(row=>row.updatedAt),recent.map(row=>row.updatedAt).sort().reverse());
  assert.ok(recent.every(row=>row.changed===undefined));
  for(const bad of [{kind:'here'},{sort:'changedAt'},{changedAfter:'2026-01-01'}])await assert.rejects(searchWorkspace(f.config,bad),error=>error.status===400);
});

test('HTTP and tools serve the list, and board, Home and graph responses carry dates',async t=>{
  const f=await fixture(t),server=await listen(f.config,{port:0});t.after(()=>closeAppServer(server));
  const get=async route=>{const response=await fetch(`http://127.0.0.1:${server.address().port}${route}`);return {status:response.status,body:await response.json()};};
  const recent=(await get('/api/search?view=list&group=board&limit=5')).body;assert.equal(recent.entries.find(entry=>entry.board.id==='live').board.drawnCount,1);
  assert.deepEqual((await get('/api/workspace?view=home&covers=0')).body.boards.map(row=>row.drawnCount),[0,0]);assert.equal(recent.entries[0].board.id,'canvas');assert.equal(recent.entries[0].changed.basis,'recorded');
  assert.equal((await get('/api/search?view=list&query=markdown%20live&boardId=canvas')).body.results[0].here,true);
  assert.equal((await get('/api/search?view=list&fields=title')).status,400);
  const board=(await get('/api/boards/canvas')).body;assert.equal(board.changes.items.map.basis,'recorded');assert.ok(board.changes.boards.live.at);
  for(const view of ['home','graph'])assert.ok((await get(`/api/workspace?view=${view}`)).body.boards.every(row=>row.changed.at));
  assert.equal((await callTool(f.config,'workspace.search',{view:'list',query:'reader fit'})).total,1);
});

test('damage elsewhere in the workspace leaves a board open, without dates',async t=>{
  const f=await fixture(t),server=await listen(f.config,{port:0});t.after(()=>closeAppServer(server));
  const get=async route=>{const response=await fetch(`http://127.0.0.1:${server.address().port}${route}`);return {status:response.status,body:await response.json()};};
  const file=path.join(workspaceRoot(f.config),'items','loose.json'),saved=await readFile(file,'utf8');await f.op('createBoard',{id:'alone',title:'Alone'});
  const opens=async()=>{const {status,body}=await get('/api/boards/alone');assert.equal(status,200);assert.equal(body.id,'alone');return 'changes' in body;};
  assert.equal(await opens(),true);
  await writeFile(file,`<<<<<<< HEAD\n${saved}`);assert.equal(await opens(),false,'a merge marker');
  // Lists over the whole workspace fail exactly as the older search does.
  const old=(await get('/api/search')).status;for(const route of ['/api/search?view=list','/api/search?view=list&group=board','/api/workspace?view=home','/api/workspace?view=graph'])assert.equal((await get(route)).status,old,route);
  await writeFile(file,saved);await copyFile(file,file.replace('loose','loose 2'));assert.equal(await opens(),false,'a sync copy');
  await rm(file.replace('loose','loose 2'));assert.equal(await opens(),true);
  // Lists that are not lists were never read by the older views; they must not close them now.
  await writeFile(file,JSON.stringify({...JSON.parse(saved),resources:{},revisions:'none'}));
  for(const route of ['/api/search','/api/search?view=list','/api/workspace?view=home','/api/workspace?view=graph'])assert.equal((await get(route)).status,200,route);
  assert.equal(await opens(),true);
});
