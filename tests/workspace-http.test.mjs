import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,mkdir,open,readFile,readdir,rename,writeFile,rm,symlink} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import {once} from 'node:events';
import {main} from '../cli.mjs';
import {loadConfig} from '../lib/config.mjs';
import {listen,closeAppServer} from '../server.mjs';
import {withStore} from '../lib/store.mjs';
import {applyOperation} from '../lib/workspace.mjs';

async function fixture(t,{legacy=false}={}){
  const root=await mkdtemp(path.join(os.tmpdir(),'tinka-workspace-http-'));
  const configPath=path.join(root,'config.json'),boards=path.join(root,'boards');
  await main(['init','--config',configPath,'--boards',boards,'--label','Graph fixture']);
  if(legacy){
    await main(['board','create','legacy','--config',configPath,'--title','Existing board']);
    const board=path.join(boards,'legacy');
    await mkdir(path.join(board,'experiments','alpha'),{recursive:true});
    await writeFile(path.join(board,'experiments','alpha','index.html'),'<link rel="stylesheet" href="style.css"><h1>Alpha</h1>');
    await writeFile(path.join(board,'experiments','alpha','style.css'),'body{color:navy}');
    await writeFile(path.join(board,'rounds.json'),JSON.stringify({rounds:[{id:'first',title:'First',concepts:[{id:'alpha',name:'Alpha',path:'experiments/alpha/index.html'}]}],revisions:{'first/alpha':[{id:'v2',name:'Later',path:'experiments/alpha/index.html'}]}}));
    await writeFile(path.join(board,'.state','notes.json'),JSON.stringify({'first/alpha':{note:'Keep me',star:true,updatedAt:4},'old/orphan':{note:'Orphan survives',star:false,updatedAt:3,extra:'raw'}}));
    await writeFile(path.join(board,'build-state.json'),JSON.stringify({concepts:{'first/alpha':{state:'review',message:'Review now',updatedAt:2},'old/orphan':{state:'ready',message:'Old work',updatedAt:1}},extra:'history'}));
  }
  const config=await loadConfig(configPath),server=await listen(config,{port:0});
  const base=`http://127.0.0.1:${server.address().port}`;
  t.after(async()=>{await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});await rm(root,{recursive:true,force:true});});
  const get=async route=>{const response=await fetch(base+route);assert.equal(response.status,200,await response.clone().text());return response.json();};
  const write=(route,body,extra={})=>fetch(base+route,{method:'POST',headers:{'content-type':'application/json','x-tinka-workspace':config.workspaceId,...extra.headers},body:JSON.stringify(body),...Object.fromEntries(Object.entries(extra).filter(([key])=>key!=='headers'))});
  const op=async operation=>{const response=await write('/api/operations',operation);assert.equal(response.status,200,await response.clone().text());return response.json();};
  return {root,configPath,boards,config,server,base,get,write,op};
}

test('tool catalog/calls and compact views preserve HTTP guards without automatic body exports',async t=>{
  const f=await fixture(t);await f.op({type:'createBoard',id:'tool-board',title:'Tool board'});
  const created=await f.op({type:'createItem',boardId:'tool-board',item:{title:'Live design doc',content:{kind:'note',text:'Private inline body sentinel'}}});
  const catalog=await f.get('/api/tools');assert.ok(catalog.tools.find(tool=>tool.name==='decoration.create').inputSchema.properties.decoration.properties.from);
  const graph=await f.get('/api/workspace?view=graph&covers=0');assert.equal(graph.items.find(item=>item.id===created.result.itemId).content,undefined);assert.ok(!JSON.stringify(graph).includes('Private inline body sentinel'));
  const home=await f.get('/api/workspace?view=home');assert.equal(home.boards[0].itemCount,1);assert.equal(home.boards[0].placements,undefined);
  assert.equal((await f.get('/api/workspace?view=header')).revision,graph.revision);
  const called=await f.write('/api/tools/call',{name:'item.get',arguments:{itemId:created.result.itemId}});assert.equal(called.status,200);assert.equal((await called.json()).content.text,'Private inline body sentinel');
  assert.equal((await f.write('/api/tools/call',{name:'item.get',arguments:{itemId:created.result.itemId}},{headers:{'x-tinka-workspace':'wrong'}})).status,403);
  assert.equal((await f.write('/api/tools/call',{name:'files.import',arguments:{workspaceId:graph.workspaceId,targetBoardId:'tool-board',targetPosition:{x:0,y:0},paths:['/etc/hosts'],expectedRevision:graph.revision,operationId:'http-import'}})).status,400);
  const cli=JSON.parse(await main(['tools','call','workspace.view','--config',f.configPath,'--json','{"view":"graph"}']));assert.deepEqual(cli,graph);
});

test('shutdown drains accepted GET and incomplete write bodies before closing their keepalive sockets',async t=>{
  const f=await fixture(t);
  await f.op({type:'createBoard',id:'drain',title:'Drain'});
  await f.op({type:'createItem',boardId:'drain',item:{id:'saved',title:'Save through shutdown'}});
  const agent=new http.Agent({keepAlive:true});
  let release,writeRequest,getRequest;
  const gate=new Promise(resolve=>{release=resolve;});
  let acquired;
  const locked=new Promise(resolve=>{acquired=resolve;});
  const holding=withStore(f.config,async()=>{acquired();await gate;});
  const response=request=>new Promise((resolve,reject)=>{
    request.once('response',res=>{let body='';res.setEncoding('utf8');res.on('data',chunk=>{body+=chunk;});res.once('end',()=>resolve({status:res.statusCode,body}));});
    request.once('error',reject);
  });
  try{
    await locked;
    let received=once(f.server,'request');
    getRequest=http.get(f.base+'/api/boards/drain/live',{agent});
    const got=response(getRequest);
    await received;
    received=once(f.server,'request');
    const body=JSON.stringify({patch:{note:'Accepted before shutdown',star:true}});
    writeRequest=http.request(f.base+'/api/items/saved/review',{method:'PATCH',agent,headers:{'content-type':'application/json','x-tinka-workspace':f.config.workspaceId,'content-length':Buffer.byteLength(body)}});
    const saved=response(writeRequest);
    writeRequest.write(body.slice(0,10));
    await received;
    let finished=false;
    const started=Date.now(),closed=closeAppServer(f.server).then(()=>{finished=true;});
    await new Promise(resolve=>setTimeout(resolve,100));
    assert.equal(finished,false,'accepted GET and incomplete write stay connected');
    release();
    writeRequest.end(body.slice(10));
    assert.equal((await got).status,200);
    assert.equal((await saved).status,200);
    await closed;
    assert(Date.now()-started<2000,'finished requests must not wait for the keepalive timeout');
    const item=JSON.parse(await readFile(path.join(f.config.workspaceRoot,'items','saved.json'),'utf8'));
    assert.equal(item.review.note,'Accepted before shutdown');assert.equal(item.review.star,true);
  }finally{release();writeRequest?.destroy();getRequest?.destroy();agent.destroy();await holding;}
});

test('HTTP migration is explicit and legacy feedback cannot overwrite canonical review',async t=>{
  const f=await fixture(t,{legacy:true});
  const sourceFiles=['board.json','rounds.json','build-state.json','.state/notes.json'];
  const originals=await Promise.all(sourceFiles.map(file=>readFile(path.join(f.boards,'legacy',file))));
  assert.deepEqual(await f.get('/api/workspace'),{enabled:false,revision:0});
  const dry=await f.write('/api/workspace/migrate',{dryRun:true});assert.equal(dry.status,200);
  assert.equal((await dry.json()).boards.length,1);
  assert.equal((await f.get('/api/workspace')).enabled,false);
  assert.deepEqual((await readdir(f.boards)).sort(),['legacy']);
  assert.equal((await f.write('/api/workspace/migrate',{})).status,400);
  assert.equal((await f.write('/api/workspace/migrate',{dryRun:false})).status,200);
  let workspace=await f.get('/api/workspace');assert.equal(workspace.enabled,true);
  assert.notEqual(workspace.workspaceId,f.config.workspaceId);
  assert.equal((await f.get('/api/boards')).boards.length,1);
  const board=await f.get('/api/boards/legacy');assert.equal(board.schemaVersion,2);
  const item=workspace.items.find(item=>item.legacy?.key==='first/alpha');
  assert.equal(item.review.note,'Keep me');assert.equal(item.revisions.length,1);
  await f.op({type:'review',itemId:item.id,patch:{note:'Canonical feedback'}});
  assert.equal((await f.write('/api/boards/legacy/notes',{'first/alpha':{note:'Stale'}},{method:'PUT'})).status,409);
  const notes=await f.get('/api/boards/legacy/notes');assert.equal(notes['first/alpha'].note,'Canonical feedback');assert.equal(notes['old/orphan'].note,'Orphan survives');
  assert.equal((await f.write('/api/workspace/migrate',{dryRun:false})).status,200);
  workspace=await f.get('/api/workspace');assert.equal(workspace.items.filter(item=>item.legacy?.key==='first/alpha').length,1);
  for(let i=0;i<sourceFiles.length;i++)assert.deepEqual(await readFile(path.join(f.boards,'legacy',sourceFiles[i])),originals[i]);
  const receipts=await readdir(path.join(f.config.workspaceRoot,'migrations'));
  const receipt=JSON.parse(await readFile(path.join(f.config.workspaceRoot,'migrations',receipts[0]),'utf8'));
  assert.equal(receipt.backups.legacy.notes['old/orphan'].extra,'raw');
  assert.equal(receipt.backups.legacy.build.extra,'history');
  await f.op({type:'deleteItem',itemIds:[board.ownerItemId]});
  assert.equal((await f.get('/api/boards')).boards.length,0);
  assert.equal((await fetch(f.base+'/api/boards/legacy')).status,404);
  assert.equal((await fetch(f.base+'/boards/legacy/')).status,404);
  assert.deepEqual(await readFile(path.join(f.boards,'legacy','board.json')),originals[0]);
});

test('operations and review enforce identity, origin, content type, bounds and optimistic revisions',async t=>{
  const f=await fixture(t);
  for(const route of ['/api/operations','/api/workspace/migrate','/api/items/item/review']){
    const body=route.endsWith('migrate')?{dryRun:false}:route.endsWith('review')?{patch:{note:'x'}}:{type:'createBoard',title:'Denied'};
    const method=route.endsWith('review')?'PATCH':'POST';
    assert.equal((await f.write(route,body,{method,headers:{'x-tinka-workspace':'wrong'}})).status,403);
    assert.equal((await f.write(route,body,{method,headers:{origin:'https://example.org'}})).status,403);
  }
  assert.equal((await f.write('/api/operations',{type:'createBoard',title:'No type'},{headers:{'content-type':'text/plain'}})).status,415);
  assert.equal((await f.write('/api/operations',{type:'createBoard',title:'x'.repeat(1_000_001)})).status,413);
  const created=await f.op({type:'createBoard',id:'ideas',title:'Ideas',expectedRevision:0,operationId:'first-board'});
  assert.equal(created.revision,1);
  const replay=await f.op({type:'createBoard',id:'ideas',title:'Ideas',expectedRevision:0,operationId:'first-board'});assert.equal(replay.replayed,true);
  assert.equal((await f.write('/api/operations',{type:'createBoard',title:'Stale',expectedRevision:0})).status,409);
  const item=await f.op({type:'createItem',boardId:'ideas',item:{id:'idea',title:'Title only'}});
  const review=await f.write('/api/items/idea/review',{expectedRevision:item.revision,patch:{note:'Useful',star:true}},{method:'PATCH'});assert.equal(review.status,200);
  assert.equal((await f.get('/api/items/idea')).review.note,'Useful');
  const settings=JSON.parse(await readFile(f.configPath,'utf8'));await writeFile(f.configPath,JSON.stringify({...settings,workspaceRoot:path.join(f.root,'changed')}));
  assert.equal((await f.write('/api/operations',{type:'review',itemId:'idea',patch:{note:'stale'}})).status,403);
  const custom=await loadConfig(f.configPath);assert.notEqual(custom.workspaceId,f.config.workspaceId);
  await writeFile(f.configPath,JSON.stringify({...settings,workspaceRoot:path.join(f.root,'changed-again')}));assert.notEqual((await loadConfig(f.configPath)).workspaceId,custom.workspaceId);
  await writeFile(f.configPath,JSON.stringify({...settings,workspaceRoot:path.join(f.boards,'.tinka')}));assert.equal((await loadConfig(f.configPath)).workspaceId,f.config.workspaceId);
});

test('declared resource roots preserve relative HTML assets, safe ranges and live source changes',async t=>{
  const f=await fixture(t);await f.op({type:'createBoard',id:'resources',title:'Resources'});
  const assets=path.join(f.root,'payload');await mkdir(path.join(assets,'page'),{recursive:true});
  await writeFile(path.join(assets,'page','index.html'),'<link href="style.css" rel="stylesheet">');
  await writeFile(path.join(assets,'page','style.css'),'first');await writeFile(path.join(assets,'.secret'),'private');
  await writeFile(path.join(f.root,'outside.txt'),'outside');await symlink(path.join(f.root,'outside.txt'),path.join(assets,'escape.txt'));
  await applyOperation(f.config,{type:'updateWorkspace',patch:{resourceRoots:{payload:{path:path.relative(f.config.workspaceRoot,assets)}}}});
  await f.op({type:'createItem',boardId:'resources',item:{id:'html',title:'HTML',content:{kind:'html',resource:{rootId:'payload',path:'page/index.html'}}}});
  assert.equal((await fetch(f.base+'/resources/payload/page/index.html')).status,200);
  const asset=await fetch(f.base+'/resources/payload/page/style.css');assert.equal(await asset.text(),'first');
  const range=await fetch(f.base+'/resources/payload/page/style.css',{headers:{range:'bytes=1-3'}});assert.equal(range.status,206);assert.equal(await range.text(),'irs');
  assert.equal((await fetch(f.base+'/resources/payload/.secret')).status,403);
  assert.equal((await fetch(f.base+'/resources/payload/escape.txt')).status,403);
  assert.equal((await fetch(f.base+'/resources/missing/page/index.html')).status,404);
  const first=await f.get('/api/boards/resources/live');await writeFile(path.join(assets,'page','style.css'),'second');await new Promise(resolve=>setTimeout(resolve,800));
  const second=await f.get('/api/boards/resources/live');assert.notEqual(second.items.html.revision,first.items.html.revision);assert.equal(second.manifestRevision,first.manifestRevision);
});

test('a page file being written comes out old or new, never half',async t=>{
  const f=await fixture(t),dir=path.join(f.root,'boards','pages'),file=path.join(dir,'page.js');await mkdir(dir,{recursive:true});
  await applyOperation(f.config,{type:'updateWorkspace',patch:{resourceRoots:{pages:{path:'../pages'}}}});
  const old='a'.repeat(200_000)+'END',next='b'.repeat(900_000)+'END',get=async()=>(await fetch(f.base+'/resources/pages/page.js')).text();
  await writeFile(file,old);assert.equal(await get(),old);
  // Written in place, in pieces: cleared, half, whole.
  for(let turn=0;turn<3;turn++){
    const handle=await open(file,'w');const reads=[get()];await new Promise(r=>setTimeout(r,20));
    await handle.write(next.slice(0,400_000));reads.push(get());await new Promise(r=>setTimeout(r,20));reads.push(get());
    await handle.write(next.slice(400_000));await handle.close();
    for(const text of await Promise.all(reads))assert.ok(text===next,`whole, not ${text.length}`);
  }
  // Replaced in one step, over and over.
  let done=false;const writer=(async()=>{for(let i=0;i<40;i++){await writeFile(file+'.new',i%2?next:old);await rename(file+'.new',file);await new Promise(r=>setTimeout(r,8));}done=true;})();
  while(!done)for(const text of await Promise.all([get(),get(),get()]))assert.ok(text===old||text===next,`whole, not ${text.length}`);
  await writer;
  const range=await fetch(f.base+'/resources/pages/page.js',{headers:{range:'bytes=-3'}});assert.equal(range.status,206);assert.equal(await range.text(),'END');
  await writeFile(path.join(dir,'big.bin'),Buffer.alloc(9*1024*1024,7));const big=await fetch(f.base+'/resources/pages/big.bin');assert.equal((await big.arrayBuffer()).byteLength,9*1024*1024);
});
test('many large pictures at once stay out of memory, and one changed on the way is the old one, or never taken for complete',async t=>{
  const f=await fixture(t),dir=path.join(f.root,'boards','pages'),size=7*1024*1024;await mkdir(dir,{recursive:true});
  await applyOperation(f.config,{type:'updateWorkspace',patch:{resourceRoots:{pages:{path:'../pages'}}}});
  await writeFile(path.join(dir,'photo.jpg'),Buffer.alloc(size,1));await new Promise(r=>setTimeout(r,100));
  // Answers that nobody reads yet.
  const ask=()=>new Promise((resolve,reject)=>http.get(f.base+'/resources/pages/photo.jpg',{agent:false},resolve).on('error',reject));
  const read=answer=>new Promise(resolve=>{let length=0;answer.on('data',data=>{length+=data.length;});answer.on('end',()=>resolve({length,complete:answer.complete}));answer.on('error',()=>resolve({length,complete:false}));});
  const before=process.memoryUsage().arrayBuffers,answers=[];
  for(let i=0;i<40;i++)answers.push(await ask()); // One after the other: the first have room, the last has not.
  await new Promise(r=>setTimeout(r,300));
  const held=(process.memoryUsage().arrayBuffers-before)/1024/1024;assert.ok(held<140,`${Math.round(held)} MB held for 280 MB of pictures`);
  const last=answers.at(-1);for(const result of await Promise.all(answers.slice(0,-1).map(read)))assert.deepEqual(result,{length:size,complete:true});
  const late=await ask();await writeFile(path.join(dir,'photo.jpg'),Buffer.alloc(size,2)); // There is room for it again, all of the old one.
  let old=true;late.on('data',data=>{old&&=data.every(byte=>byte===1);});assert.deepEqual(await read(late),{length:size,complete:true});assert.equal(old,true);
  const cut=await read(last);assert.equal(cut.complete,false,'the one there was no room for');assert.ok(cut.length<size);
  await new Promise(r=>setTimeout(r,100));
  for(let i=0;i<30;i++)(await ask()).destroy(); // Given up half-way, they leave the room to others.
  await new Promise(r=>setTimeout(r,100));const next=await ask();await writeFile(path.join(dir,'photo.jpg'),Buffer.alloc(size,3));assert.deepEqual(await read(next),{length:size,complete:true});
});
test('CLI initializes empty workspaces and operates through the same transaction model',async t=>{
  const f=await fixture(t);
  assert.equal(JSON.parse(await main(['workspace','init','--config',f.configPath])).dryRun,true);
  assert.equal((await f.get('/api/workspace')).enabled,false);
  await main(['workspace','init','--config',f.configPath,'--apply']);assert.equal((await f.get('/api/workspace')).enabled,true);
  await main(['board','create','cli-board','--config',f.configPath,'--title','CLI board']);
  const operation=path.join(f.root,'operation.json');await writeFile(operation,JSON.stringify({type:'createItem',boardId:'cli-board',item:{id:'cli-item',title:'CLI item'}}));
  await main(['workspace','op','--config',f.configPath,'--file',operation]);
  await main(['status','--config',f.configPath,'--board','cli-board','cli-item','building','Observed work']);
  assert.equal(JSON.parse(await main(['item','show','cli-item','--config',f.configPath])).build.state,'building');
  assert.equal((await f.get('/api/items/cli-item')).build.message,'Observed work');
  assert.deepEqual((await readdir(f.boards)).sort(),['.tinka']);
});

async function waitForFile(file){
  const deadline=Date.now()+2000;
  while(Date.now()<deadline){try{await readFile(file);return;}catch(error){if(error.code!=='ENOENT')throw error;}await new Promise(resolve=>setTimeout(resolve,10));}
  throw new Error(`Lock was not acquired: ${path.basename(path.dirname(file))}`);
}

test('migration waits for an acknowledged legacy notes write and imports its final feedback',async t=>{
  const f=await fixture(t,{legacy:true}),lock=path.join(f.boards,'legacy/.state/.notes.lock');
  await mkdir(lock);
  const saving=f.write('/api/boards/legacy/notes',{'first/alpha':{note:'Saved during conversion',star:true,updatedAt:99}},{method:'PUT'});
  await waitForFile(path.join(f.config.workspaceRoot,'.mutation-lock/owner.json'));
  let finished=false;const migrating=f.write('/api/workspace/migrate',{dryRun:false}).then(response=>{finished=true;return response;});
  await new Promise(resolve=>setTimeout(resolve,40));assert.equal(finished,false);
  await rm(lock,{recursive:true});
  assert.equal((await saving).status,200);assert.equal((await migrating).status,200);
  const item=(await f.get('/api/workspace')).items.find(item=>item.legacy?.key==='first/alpha');assert.equal(item.review.note,'Saved during conversion');
});

test('migration serializes legacy CLI status before capturing canonical build state',async t=>{
  const f=await fixture(t,{legacy:true}),lock=path.join(f.boards,'legacy/.build-state.lock');
  await mkdir(lock);
  const saving=main(['status','--config',f.configPath,'--board','legacy','first/alpha','ready','Checked before conversion']);
  await waitForFile(path.join(f.config.workspaceRoot,'.mutation-lock/owner.json'));
  let finished=false;const migrating=f.write('/api/workspace/migrate',{dryRun:false}).then(response=>{finished=true;return response;});
  await new Promise(resolve=>setTimeout(resolve,40));assert.equal(finished,false);
  await rm(lock,{recursive:true});
  assert.match(await saving,/ready/);assert.equal((await migrating).status,200);
  const item=(await f.get('/api/workspace')).items.find(item=>item.legacy?.key==='first/alpha');assert.equal(item.build.message,'Checked before conversion');assert.equal(item.build.state,'ready');
});

test('migrated revision dependencies outside the entry folder keep live refresh tracking',async t=>{
  const f=await fixture(t,{legacy:true}),boardRoot=path.join(f.boards,'legacy');
  const manifest=JSON.parse(await readFile(path.join(boardRoot,'rounds.json'),'utf8'));
  manifest.revisions['first/alpha'][0].dependencies=['variant-data'];
  await writeFile(path.join(boardRoot,'rounds.json'),JSON.stringify(manifest));
  await mkdir(path.join(boardRoot,'variant-data'));
  await writeFile(path.join(boardRoot,'variant-data','settings.json'),'{"theme":"first"}');
  assert.equal((await f.write('/api/workspace/migrate',{dryRun:false})).status,200);
  const item=(await f.get('/api/workspace')).items.find(item=>item.legacy?.key==='first/alpha');
  const before=await f.get('/api/boards/legacy/live');
  await writeFile(path.join(boardRoot,'variant-data','settings.json'),'{"theme":"second"}');
  await new Promise(resolve=>setTimeout(resolve,800));
  const after=await f.get('/api/boards/legacy/live');
  assert.notEqual(after.items[item.id].revision,before.items[item.id].revision);
  assert.equal(after.manifestRevision,before.manifestRevision);
  assert.equal(after.shellRevision,before.shellRevision);
});

test('Home merges graph and legacy boards by creation, while child snapshots expose actual board birth without writes',async t=>{
  const f=await fixture(t);
  for(const [id,createdAt] of [['alpha','2020-01-01'],['zulu','2024-01-01'],['undated','invalid']]){
    await main(['board','create',id,'--config',f.configPath,'--title',id]);
    const file=path.join(f.boards,id,'board.json'),b=JSON.parse(await readFile(file));
    await writeFile(file,JSON.stringify({...b,createdAt}));
  }
  assert.deepEqual((await f.get('/api/boards')).boards.map(b=>b.id),['zulu','alpha','undated']);
  await f.op({type:'createBoard',id:'middle',title:'Middle'});
  const file=path.join(f.config.workspaceRoot,'boards/middle.json'),b=JSON.parse(await readFile(file));
  await writeFile(file,JSON.stringify({...b,createdAt:'2022-01-01'}));
  assert.deepEqual((await f.get('/api/boards')).boards.map(b=>b.id),['zulu','middle','alpha','undated']);
  await f.op({type:'updateBoard',boardId:'middle',patch:{title:'AAA renamed'}});
  const oldItem=(await f.op({type:'createItem',boardId:'middle',item:{title:'Old note',createdAt:'2001-01-01'}})).result;
  const child=(await f.op({type:'createBoard',id:'child',itemId:oldItem.itemId,title:'New child'})).result;
  const saved=await readFile(file),snap=await f.get('/api/boards/middle');
  assert.equal(snap.items[oldItem.itemId].createdAt,'2001-01-01');
  assert.equal(snap.childBoardCreatedAt.child,(await f.get('/api/boards/child')).createdAt);
  assert.notEqual(snap.childBoardCreatedAt.child,snap.items[oldItem.itemId].createdAt);
  assert.deepEqual(await readFile(file),saved,'derived display data is never persisted');
  assert.equal(JSON.parse(saved).childBoardCreatedAt,undefined);
  assert.deepEqual((await f.get('/api/boards')).boards.filter(b=>b.id!==child.boardId).map(b=>b.id),['zulu','middle','alpha','undated']);
});
