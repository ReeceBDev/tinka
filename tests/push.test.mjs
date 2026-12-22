import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs,{mkdtemp,mkdir,writeFile,rm,rename,stat} from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import os from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {main} from '../cli.mjs';
import {loadConfig} from '../lib/config.mjs';
import {listen,closeAppServer} from '../server.mjs';
import {createPushHub} from '../lib/push.mjs';
const run=promisify(execFile),pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function fixture(t){
  const root=await mkdtemp(path.join(os.tmpdir(),'tinka-push-')),configPath=path.join(root,'config.json'),boards=path.join(root,'boards');
  await main(['init','--config',configPath,'--boards',boards,'--label','Push fixture']);
  await main(['workspace','init','--config',configPath,'--apply']);
  const config=await loadConfig(configPath);
  const op=async operation=>JSON.parse(await main(['workspace','op','--config',configPath,'--json',JSON.stringify(operation)]));
  await op({type:'createBoard',id:'ideas',title:'Ideas'});
  const assets=path.join(root,'assets');await mkdir(assets);await writeFile(path.join(assets,'page.html'),'<h1>One</h1>');
  await op({type:'updateWorkspace',patch:{resourceRoots:{assets:{path:path.relative(config.workspaceRoot,assets)}}}});
  await op({type:'createItem',boardId:'ideas',item:{id:'page',title:'Page',content:{kind:'html',resource:{rootId:'assets',path:'page.html'}}}});
  const server=await listen(config,{port:0}),base=`http://127.0.0.1:${server.address().port}`;
  t.after(async()=>{await closeAppServer(server);await rm(root,{recursive:true,force:true});});
  const cli=operation=>run(process.execPath,['cli.mjs','workspace','op','--config',configPath,'--json',JSON.stringify(operation)],{cwd:path.resolve(import.meta.dirname,'..')});
  return {root,configPath,config,server,base,assets,cli};
}
async function stream(t,f,board='ideas'){
  const abort=new AbortController(),events=[];
  const response=await fetch(`${f.base}/api/events?workspace=${f.config.workspaceId}${board?`&board=${board}`:''}`,{signal:abort.signal});assert.equal(response.status,200);
  const reader=response.body.getReader(),decoder=new TextDecoder();let buffer='';
  const reading=(async()=>{try{while(true){const {value,done}=await reader.read();if(done)break;buffer+=decoder.decode(value,{stream:true});let index;while((index=buffer.indexOf('\n\n'))>=0){const block=buffer.slice(0,index);buffer=buffer.slice(index+2);const event=/^event: (.+)$/m.exec(block)?.[1],data=/^data: (.+)$/m.exec(block)?.[1];if(event&&data)events.push({event,data:JSON.parse(data)});}}}catch{}})();
  const close=async()=>{abort.abort();await reading;};t.after(close);
  async function until(predicate,timeout=7000){const start=Date.now();while(Date.now()-start<timeout){const found=events.find(predicate);if(found)return found.data;await pause(20);}assert.fail(`No matching push event: ${JSON.stringify(events)}`);}
  return {events,until,close};
}

test('SSE observes external CLI and atomic resource edits, resyncs, and releases idle watchers',async t=>{
  const f=await fixture(t),s=await stream(t,f);
  const first=await s.until(e=>e.event==='snapshot');assert.equal(first.runtimeId,f.config.workspaceId);
  await f.cli({type:'updateItem',itemId:'page',patch:{title:'Changed by another process'}});
  const metadata=await s.until(e=>e.event==='snapshot'&&e.data.manifestRevision!==first.manifestRevision);
  await writeFile(path.join(f.assets,'replacement.html'),'<h1>Resource updated independently</h1>');await rename(path.join(f.assets,'replacement.html'),path.join(f.assets,'page.html'));
  const resource=await s.until(e=>e.event==='snapshot'&&e.data.manifestRevision===metadata.manifestRevision&&e.data.items.page.revision!==metadata.items.page.revision);
  await s.close();await pause(50);assert.equal(f.server.pushHub.diagnostics().watchers,0);
  await f.cli({type:'updateItem',itemId:'page',patch:{title:'Changed while disconnected'}});
  const resumed=await stream(t,f);const latest=await resumed.until(e=>e.event==='snapshot');assert.notEqual(latest.manifestRevision,resource.manifestRevision);
  await pause(1200);const count=resumed.events.length,idle=f.server.pushHub.diagnostics();
  await pause(1300);const after=f.server.pushHub.diagnostics();assert.ok(after.snapshotBuilds-idle.snapshotBuilds<=after.filesystemEvents-idle.filesystemEvents,'snapshot builds require filesystem events, including concurrent source-shell edits');if(after.filesystemEvents===idle.filesystemEvents){assert.equal(resumed.events.length,count);assert.equal(after.generation,idle.generation);assert.equal(after.rootChecks,idle.rootChecks);}
  await closeAppServer(f.server);assert.equal(f.server.pushHub.diagnostics().watchers,0);
});

test('push runtime/origin guards and independent instances isolate notifications',async t=>{
  const a=await fixture(t),b=await fixture(t),sa=await stream(t,a,''),sb=await stream(t,b,'');
  await sa.until(e=>e.event==='change');await sb.until(e=>e.event==='change');
  assert.equal((await fetch(`${a.base}/api/events?workspace=${b.config.workspaceId}`)).status,403);
  assert.equal((await fetch(`${a.base}/api/events?workspace=${a.config.workspaceId}`,{headers:{origin:'https://example.org'}})).status,403);
  const aCount=sa.events.length,bCount=sb.events.length;
  await a.cli({type:'createBoard',id:'other',title:'Other'});
  await sa.until((_e)=>sa.events.length>aCount);
  await pause(1200);assert.equal(sb.events.length,bCount);
  await closeAppServer(a.server);assert.equal((await fetch(b.base+'/api/health')).status,200);
});

// A response double: records when each snapshot frame is written, per board.
function subscriber(hub,board,start){
  const res={destroyed:false,writableEnded:false,writableLength:0,snapshots:[],writeHead(){},once(){},end(){this.writableEnded=true;},write(chunk){if(/^event: snapshot$/m.test(chunk))res.snapshots.push(Date.now()-start);}};
  hub.subscribe({},res,board);return res;
}
async function settled(res,timeout=10000){const start=Date.now();while(!res.snapshots.length&&Date.now()-start<timeout)await pause(10);return res.snapshots[0];}

test('a slow board delays no other board, and a new subscriber never waits for the debounce',async t=>{
  const f=await fixture(t),calls=[];
  // The debounce is far longer than any build, so waiting on it would show.
  const hub=createPushHub(f.config,{coalesceMs:5000,snapshot:async(board,memo)=>{calls.push([board,memo]);await pause(board==='heavy'?1200:0);return {revision:board};}});
  t.after(()=>hub.close());
  const start=Date.now(),heavy=subscriber(hub,'heavy',start),small=subscriber(hub,'small',start);
  assert.ok(await settled(small)<600,'the small board is sent before the heavy board finishes');
  assert.ok(await settled(heavy)>=1100);
  assert.equal(calls[0][1],calls[1][1],'boards of one flush share one memo');
  hub.invalidate();await pause(100);
  assert.ok(await settled(subscriber(hub,'fresh',Date.now()))<600,'a pending filesystem debounce does not hold a new subscriber');
  await pause(200);
  // A flush is rebuilding the heavy board: the newcomer waits for it, not for a fresh debounce.
  assert.ok(await settled(subscriber(hub,'other',Date.now()))<2500,'a subscriber arriving mid-flush gets an immediate follow-up');
});

// Holds the nth taking of the workspace lock at its weakest point, in the app's modules too:
// the lock folder exists and does not say yet who owns it. Exiting now would leave it that way.
function holdLock(t,config,nth){
  const original=fs.mkdir,lock=path.join(config.workspaceRoot,'.mutation-lock');let release,reached;
  const gate=new Promise(resolve=>{release=resolve;}),held=new Promise(resolve=>{reached=resolve;}),state={taken:0,held,release};
  fs.mkdir=async(target,...rest)=>{const made=await original(target,...rest);if(target===lock&&++state.taken===nth){reached();await gate;}return made;};
  syncBuiltinESMExports();
  t.after(()=>{release();fs.mkdir=original;syncBuiltinESMExports();});
  return state;
}
const exists=file=>stat(file).then(()=>true,()=>false);

// A live update first reads the folders to watch, then each open board, one at a time.
for(const [nth,reading] of [[1,'the folders to watch'],[2,'the first of three boards']])test(`stopping while a live update reads ${reading} leaves no lock behind`,async t=>{
  const f=await fixture(t);for(const id of ['second','third'])await f.cli({type:'createBoard',id,title:id});
  for(const board of ['ideas','second','third'])await (await stream(t,f,board)).until(e=>e.event==='snapshot');
  while(f.server.pushHub.diagnostics().running)await pause(5);
  const lock=holdLock(t,f.config,nth);await f.cli({type:'updateBoard',boardId:'ideas',patch:{title:'Changed'}});
  await lock.held;assert.equal(await exists(path.join(f.config.workspaceRoot,'.mutation-lock/owner.json')),false);
  let closed=false;const closing=closeAppServer(f.server).then(()=>{closed=true;});
  assert.equal(closeAppServer(f.server),closeAppServer(f.server),'closing again waits for the same stop');
  await Promise.race([closing,pause(400)]);assert.equal(closed,false,'the stop waits for the read that holds the lock');
  lock.release();await closing;
  assert.equal(await exists(path.join(f.config.workspaceRoot,'.mutation-lock')),false);
  await pause(200);assert.equal(lock.taken,nth,'nothing takes the lock once the stop has begun');
});

test('a reconnect that reads the folders to watch is reported as under way until it lets go of the lock',async t=>{
  const f=await fixture(t),under=new Set();
  // The board always fails, so the hub retries on its own; the debounce never fires.
  const hub=createPushHub(f.config,{coalesceMs:60_000,snapshot:async()=>{throw new Error('unreadable');},track:task=>{under.add(task);const done=()=>under.delete(task);task.then(done,done);return task;}});
  t.after(()=>hub.close());
  const lock=holdLock(t,f.config,2);subscriber(hub,'ideas',Date.now());await lock.held;
  assert.equal(hub.diagnostics().running,false,'no live update is running, only the retry');
  hub.close();assert.equal(under.size,1);
  lock.release();await Promise.all(under);assert.equal(await exists(path.join(f.config.workspaceRoot,'.mutation-lock')),false);
});

test('a live update still starting when the stop arrives reads nothing under the lock',async t=>{
  const f=await fixture(t);let hub,asked=0;
  // Reading the config is the first thing an update does; the stop arrives right then.
  const config={...f.config,get configPath(){asked++;hub.close();return f.configPath;}};
  hub=createPushHub(config,{snapshot:async()=>({revision:'one'})});subscriber(hub,'ideas',Date.now());
  while(!asked||hub.diagnostics().running)await pause(5);
  assert.equal(hub.diagnostics().rootChecks,0);
});
