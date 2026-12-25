import http from 'node:http';
import {newestBoardsFirst} from './public/board-order.js';
import {open,realpath,readFile} from 'node:fs/promises';
import path from 'node:path';
import {pipeline} from 'node:stream/promises';
import {fileURLToPath} from 'node:url';
import {boardResponse,discoverBoards,loadBoard,readNotes,writeNotes} from './lib/boards.mjs';
import {loadConfig,publicConfig,VERSION,PORT_MIN,PORT_MAX,PORT_ATTEMPTS,portCandidates,savePort} from './lib/config.mjs';
import {buildWorkspaceLiveState,createLiveState,createWorkspaceLiveState} from './lib/live.mjs';
import {createPushHub} from './lib/push.mjs';
import {boardDirectory,existingInside,HttpError,safeRelative} from './lib/paths.mjs';
import {readWorkspace,workspaceHeader,workspaceView,getBoardSnapshot,getItemSnapshot,boardExists,applyOperation,applyFileImport} from './lib/workspace.mjs';
import {listTools,callTool,toolDefinition} from './lib/tools.mjs';
import {discoveryCatalog,searchWorkspace} from './lib/discovery.mjs';
import {boardChanges,listWorkspace} from './lib/recent.mjs';
import {listFeedback} from './lib/feedback.mjs';
import {listHighlights} from './lib/highlights.mjs';
import {migrateLegacy} from './lib/migrate.mjs';
import {resolveResource,resourceUrl} from './lib/resources.mjs';
import {withStore} from './lib/store.mjs';
import {createLinkPreview} from './lib/link-preview.mjs';
import {readImportRequest} from './lib/file-import.mjs';
import {createDocument,saveDocument} from './lib/documents.mjs';
import {wantsReturnMark,injectReturnMark,resourcePlaces} from './lib/return-mark.mjs';
import {createUpdateService} from './lib/update-browser.mjs';
import {createInboxWaiter} from './lib/inbox-wait.mjs';
import {createPictureService,pictureFile,picturesRoot} from './lib/pictures.mjs';
import {runtimeProof} from './lib/runtime.mjs';
import {answersWeb} from './lib/web-request.mjs';

const appRoot=path.dirname(fileURLToPath(import.meta.url));
const publicRoot=path.join(appRoot,'public');
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.wasm':'application/wasm','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.gif':'image/gif','.ico':'image/x-icon','.json':'application/json; charset=utf-8','.md':'text/markdown; charset=utf-8','.txt':'text/plain; charset=utf-8','.pdf':'application/pdf','.mp4':'video/mp4','.webm':'video/webm','.woff2':'font/woff2'};
const noStore={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
const closing=new WeakMap();
async function settleRequests(server,timeout=10000){
  const deadline=Date.now()+timeout;
  while(server.activeRequests?.size&&Date.now()<deadline)await Promise.race([Promise.allSettled([...server.activeRequests]),new Promise(resolve=>setTimeout(resolve,Math.max(0,deadline-Date.now())).unref())]);
}
export function closeAppServer(server){
  // Resolve only after the sockets close and every accepted request handler has settled: a
  // client that disconnects mid-request (a closing browser, say) frees its socket while the
  // handler may still be taking the metadata lock or writing derived indexes. Live updates read
  // outside any request, so their lock-taking reads are tracked too: exiting during one would
  // leave a lock nobody owns.
  if(!closing.has(server)){server.pushHub?.close();server.inboxWaiter?.stop();const pictures=server.pictures?.close();closing.set(server,new Promise(resolve=>server.close(resolve)).then(()=>settleRequests(server)).then(()=>pictures));}
  return closing.get(server);
}
function sendJson(res,status,value){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8',...noStore});res.end(JSON.stringify(value));}
function decodeSegment(value){try{return decodeURIComponent(value);}catch{throw new HttpError(400,'Invalid URL encoding.');}}
function sendError(res,error){if(res.headersSent){res.destroy();return;}const status=Number.isInteger(error.status)&&error.status>=400&&error.status<=599?error.status:500;sendJson(res,status,{error:status===500?'Request failed.':error.message,...(error.revision!==undefined?{revision:error.revision}:{}),...(typeof error.currentRevision==='string'?{currentRevision:error.currentRevision}:{}),...(['WORKSPACE_REVISION_CHANGED','GUARDED_BASELINE_INVALID','GUARDED_PRECONDITION_CHANGED','WORKSPACE_BUSY','UNDO_REFUSED','NEWER_THINGS_HIDDEN'].includes(error.code)?{code:error.code}:{}),...(error.conflict?{conflict:error.conflict}:{})});}
async function requestJson(req){
  if(!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']||''))throw new HttpError(415,'Content-Type must be application/json.');
  let total=0;const chunks=[];
  for await(const chunk of req){total+=chunk.length;if(total>1_000_000)throw new HttpError(413,'Request too large.');chunks.push(chunk);}
  try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw new HttpError(400,'Invalid JSON.');}
}
// SERVER-HOSTING PATCH (divinearts fork): the allowed request-target origins
// come from TINKA_PUBLIC_ORIGINS (comma-separated, e.g.
// "http://tinka.divinearts.co.uk") in addition to the loopback pair, so a
// reverse proxy on a DNS name can serve this instance. The default stays
// loopback-only; when the env var is unset this function returns exactly what
// upstream returned.
const publicOrigins=()=>String(process.env.TINKA_PUBLIC_ORIGINS||'').split(',').map(s=>s.trim().toLowerCase()).filter(Boolean);
const loopbackOrigins=server=>{const port=server.address()?.port;return new Set([`http://127.0.0.1:${port}`,`http://localhost:${port}`,...publicOrigins()]);};
// Every request must be addressed to this listener by name. Binding to
// 127.0.0.1 alone does not stop a page whose DNS name later resolves to
// 127.0.0.1 (DNS rebinding) from reading boards, notes and paths.
function checkHost(req,server){
  if(!loopbackOrigins(server).has(`http://${String(req.headers.host||'').toLowerCase()}`))throw new HttpError(403,`Tinka answers only requests to http://127.0.0.1:${server.address()?.port}/ on this computer.`);
}
function checkWriteOrigin(req,server){
  const allowed=loopbackOrigins(server);
  const host=`http://${String(req.headers.host||'').toLowerCase()}`;
  const origin=req.headers.origin?String(req.headers.origin).toLowerCase():undefined;
  if(!allowed.has(host)||origin&&!allowed.has(origin))throw new HttpError(403,'Cross-origin write denied.');
  if(req.headers['sec-fetch-site']==='cross-site')throw new HttpError(403,'Cross-origin write denied.');
}
async function checkWrite(req,server,config){
  checkWriteOrigin(req,server);
  const current=await loadConfig(config.configPath).catch(()=>{throw new HttpError(403,'Workspace configuration changed. Restart this instance.');});
  if(req.headers['x-tinka-workspace']!==config.workspaceId||current.workspaceId!==config.workspaceId||current.workspaceRoot!==config.workspaceRoot)throw new HttpError(403,'Workspace changed. Reload before saving.');
}
async function loadGraphBoard(config,id,options){
  const board=await getBoardSnapshot(config,id,options);
  if(board)return board;
  // A deleted migrated board still has its original payload folder. It must
  // not reappear as a legacy board merely because its owner was tombstoned.
  if(await boardExists(config,id))throw new HttpError(404,'Board not found.');
  return null;
}
async function boardCatalog(config){
  const catalog=await discoveryCatalog(config);
  if(!catalog)return discoverBoards(config);
  const workspace={...catalog.metadata,items:Object.values(catalog.index.items),boards:Object.values(catalog.index.boards)};
  const home=new Set(workspace.homeBoardIds||[]);
  const migrated=new Set(workspace.boards.flatMap(board=>[board.id,board.legacyBoardId].filter(Boolean)));
  const legacy=await discoverBoards(config,{excludeIds:migrated});
  const items=new Map(workspace.items.map(item=>[item.id,item]));
  const boards=workspace.boards.filter(board=>home.has(board.id)&&!items.get(board.ownerItemId)?.deleted).map(board=>{
    const placements=(board.placements||[]).filter(p=>!p.archived);
    return {id:board.id,schemaVersion:2,ownerItemId:board.ownerItemId,title:board.title,description:board.description,createdAt:board.createdAt,updatedAt:board.updatedAt,conceptCount:placements.length,roundCount:board.roundCount,revisionCount:placements.reduce((sum,p)=>sum+(items.get(p.itemId)?.revisions||0),0),buildingCount:placements.filter(p=>items.get(p.itemId)?.state==='building').length,...(board.cover?{cover:board.cover}:{}),...(items.get(board.ownerItemId)?.preview?{preview:items.get(board.ownerItemId).preview}:{})};
  });
  return {...legacy,boards:newestBoardsFirst([...legacy.boards.filter(board=>!migrated.has(board.id)),...boards]),workspaceRevision:workspace.revision,revision:`${legacy.revision}:${workspace.revision}`};
}
// Agents write pages while people look at them. A file replaced in one step is read from the one file
// that was opened, so it is the old or the new one. A file written in place is read again until it
// has been still for a moment. (A writer that pauses longer than that cannot be told from one that
// is done, and a file that never rests is sent as it is after two seconds. An empty file has probably
// just been cleared to be written, so it gets a second.)
// What a page is made of is read whole before the first byte goes out. So is a picture, as long as all
// those on their way together fit in ROOM; a board of photographs does not fill the memory. The others,
// films and other large files are sent in pieces: if one changes on the way, its last piece is held back
// and the connection ends, so nobody takes it for complete.
const SETTLE=60,EMPTY=1000,WHOLE=8*1024*1024,SMALL=256*1024,PIECE=256*1024,ROOM=64*1024*1024;
let held=0;
function roomFor(res,file,size){
  if(size<=SMALL||pageText(file))return true;
  if(size>WHOLE||held+size>ROOM||res.closed)return false;
  held+=size;res.once('close',()=>{held-=size;});return true;
}
const pageText=file=>/^(text\/|application\/(json|wasm)|image\/svg)/.test(types[path.extname(file).toLowerCase()]||'');
async function* pieces({handle,rest},start,end){
  for(let at=start;at<=end;){
    const length=Math.min(PIECE,end-at+1),{bytesRead,buffer}=await handle.read(Buffer.allocUnsafeSlow(length),0,length,at);
    if(rest&&at+bytesRead>end){const now=await handle.stat();if(now.mtimeMs!==rest.mtimeMs||now.size!==rest.size)throw Error('Changed while it was sent.');}
    if(!bytesRead)throw Error('Shorter than it was.');
    at+=bytesRead;yield buffer.subarray(0,bytesRead);
  }
}
async function openSettled(file,whole){
  for(const until=Date.now()+2000;;){
    const handle=await open(file,'r');
    try{
      const before=await handle.stat(),age=Date.now()-before.mtimeMs,last=Date.now()>=until;
      // Just written, a file can seem a moment younger than now; far in the future is only a wrong clock.
      if(last||age<-1000||age>=(before.size?SETTLE:EMPTY)){
        if(before.size>(whole?WHOLE:SMALL))return {handle,size:before.size,rest:last?null:before};
        const body=await handle.readFile(),after=await handle.stat();
        if(last||after.mtimeMs===before.mtimeMs&&after.size===before.size&&body.length===before.size){await handle.close();return {body,size:body.length};}
      }
      await handle.close();await new Promise(resolve=>setTimeout(resolve,Math.max(5,SETTLE-Math.max(0,age))));
    }catch(error){await handle.close().catch(()=>{});throw error;}
  }
}
async function sendFile(req,res,root,relative,{url=null,cache='no-cache'}={}){
  const file=await existingInside(root,relative);
  const {body:whole,handle,size,rest}=req.method==='HEAD'?{size:file.stat.size}:await openSettled(file.path,roomFor(res,file.path,file.stat.size));
  const send=(start,end)=>{
    if(whole){res.end(whole.subarray(start,end+1));return;}
    pipeline(pieces({handle,rest},start,end),res).catch(()=>res.destroy()).finally(()=>handle.close().catch(()=>{}));
  };
  try{
  const headers={'Content-Type':types[path.extname(file.path).toLowerCase()]||'application/octet-stream','X-Content-Type-Options':'nosniff','Cache-Control':cache,'Accept-Ranges':'bytes'};
  // Project HTML opened as the page itself gets the "Back to Tinka" mark (lib/return-mark.mjs);
  // frames, ranges, curl and agents get the file's exact bytes, so caches must key on the header.
  if(url&&/^text\/html\b/i.test(headers['Content-Type'])){
    headers.Vary='Sec-Fetch-Dest';
    if(wantsReturnMark(req,url,headers['Content-Type'],size)){
      const original=whole||await readFile(file.path);
      const body=injectReturnMark(original)||original;
      res.writeHead(200,{...headers,'Content-Length':body.length});
      res.end(req.method==='HEAD'?undefined:body);return;
    }
  }
  const range=req.headers.range;
  if(range){
    const match=/^bytes=(\d*)-(\d*)$/.exec(range);
    if(!match)throw new HttpError(416,'Invalid range.');
    const suffix=match[1]===''?Number(match[2]):null;
    const start=suffix!==null?Math.max(0,size-suffix):Number(match[1]);
    const requestedEnd=match[1]===''?size-1:match[2]===''?size-1:Number(match[2]);
    const end=Math.min(requestedEnd,size-1);
    if(!Number.isSafeInteger(start)||!Number.isSafeInteger(requestedEnd)||suffix===0||start>end||start>=size)throw new HttpError(416,'Invalid range.');
    res.writeHead(206,{...headers,'Content-Range':`bytes ${start}-${end}/${size}`,'Content-Length':end-start+1});
    if(req.method==='HEAD'){res.end();return;}
    send(start,end);return;
  }
  res.writeHead(200,{...headers,'Content-Length':size});
  if(req.method==='HEAD'){res.end();return;}
  send(0,size-1);
  }catch(error){await handle?.close().catch(()=>{});throw error;}
}

export function createAppServer(config,{updates=createUpdateService(config),runtimeToken}={}){
  const live=new Map();
  // Board reads take the workspace lock. Boards build concurrently, but their
  // reads queue here, so they never crowd the lock against each other or writes.
  // Once the server is closing, a read still queued never starts.
  let reading=Promise.resolve();
  const track=task=>{const done=()=>server.activeRequests.delete(task);server.activeRequests.add(task);task.then(done,done);return task;};
  const push=createPushHub(config,{track,snapshot:async(id,memo)=>{
    const read=track(reading.then(()=>{if(closing.has(server))throw new HttpError(503,'Tinka is stopping.');return loadGraphBoard(config,id);}));reading=read.catch(()=>{});
    const graph=await read;
    return graph?buildWorkspaceLiveState(config,id,{board:graph,memo}):createLiveState(config,id,{cacheMs:0})();
  }});
  const inbox=createInboxWaiter(config,{onPresence:value=>push.presence(value)});
  const pictures=createPictureService(config,{base:()=>`http://127.0.0.1:${server.address().port}/`});
  const server=http.createServer(answersWeb(async(req,res)=>{
    let settled;const task=new Promise(resolve=>settled=resolve);server.activeRequests.add(task);
    // close() removes currently idle sockets. An accepted request can become
    // idle later, after its complete response (and any metadata write) drains.
    res.once('finish',()=>{if(closing.has(server))setImmediate(()=>server.closeIdleConnections());});
    try{
      checkHost(req,server);
      const url=new URL(req.url,'http://localhost');
      let pathname=url.pathname;
      if(config.legacyBoard&&['/api/live','/api/notes'].includes(pathname))pathname=`/api/boards/${config.legacyBoard}/${pathname.slice(5)}`;
      const method=req.method;
      if(config.legacyBoard&&method==='GET'&&pathname==='/rounds.js'){
        const board=await loadBoard(config,config.legacyBoard);
        res.writeHead(200,{'Content-Type':'text/javascript; charset=utf-8',...noStore});
        res.end(`export const rounds=${JSON.stringify(board.manifest.rounds)};\nexport const revisions=${JSON.stringify(board.manifest.revisions)};\n`);return;
      }
      if(config.legacyBoard&&/^\/(rounds|shared|assets)\//.test(pathname))pathname=`/boards/${config.legacyBoard}/files${pathname}`;
      if(pathname==='/api/events'&&method==='GET'){
        checkWriteOrigin(req,server);
        const current=await loadConfig(config.configPath);
        if(url.searchParams.get('workspace')!==config.workspaceId||current.workspaceId!==config.workspaceId||current.workspaceRoot!==config.workspaceRoot)throw new HttpError(403,'Workspace changed. Reload this page.');
        const board=url.searchParams.get('board');if(board){if(!await loadGraphBoard(config,board,{versionStacks:false}))await boardDirectory(config.boardsRoot,board);}
        push.subscribe(req,res,board);return;
      }
      // SERVER-HOSTING PATCH (divinearts fork): /healthz answers the same
      // body — the platform health contract's canonical path (template/healthz.md).
      if((pathname==='/api/health'||pathname==='/healthz')&&method==='GET'){
        const challenge=url.searchParams.get('challenge');
        const proof=runtimeToken&&/^[0-9a-f-]{36}$/.test(challenge||'')?{proof:runtimeProof(runtimeToken,{challenge,configPath:config.configPath})}:{};
        sendJson(res,200,{app:'board-room',status:'ok',version:process.env.APP_VERSION||VERSION,configPath:config.configPath,boardsRoot:config.boardsRoot,projectLabel:config.projectLabel,workspaceId:config.workspaceId,port:server.address().port,url:`http://127.0.0.1:${server.address().port}/`,...proof});return;
      }
      if(pathname==='/api/config'&&method==='GET'){sendJson(res,200,publicConfig(config));return;}
      if(pathname==='/api/tools'&&method==='GET'){sendJson(res,200,listTools());return;}
      // This project's updates (lib/update-browser.mjs): a read-only state and
      // same-origin writes. An install broadcasts updating over SSE and starts `update now` detached.
      if(pathname==='/api/update'&&method==='GET'){sendJson(res,200,await updates.view());return;}
      if(pathname==='/api/update/install'||pathname==='/api/update/preference'||pathname==='/api/update/updating'){
        if(method!=='POST')throw new HttpError(405,'Method not allowed.');
        await checkWrite(req,server,config);const input=await requestJson(req);
        if(pathname==='/api/update/updating'){
          if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(key=>!['from','to','display'].includes(key))||['from','to','display'].some(key=>input[key]!==undefined&&(typeof input[key]!=='string'||input[key].length>64)))throw new HttpError(400,'Provide {from?,to?,display?}.');
          push.updating({from:input.from||'',to:input.to||'',display:input.display||input.to||''});
          sendJson(res,200,{ok:true});return;
        }
        if(pathname==='/api/update/install'){
          const started=await updates.install(input);
          if(started?.install)push.updating({from:started.install.from,to:started.install.to,display:started.install.display});
          sendJson(res,202,started);return;
        }
        sendJson(res,200,await updates.preference(input));return;
      }
      if(pathname==='/api/tools/call'&&method==='POST'){
        await checkWrite(req,server,config);const input=await requestJson(req);
        if(!input||typeof input!=='object'||Array.isArray(input)||typeof input.name!=='string'||Object.keys(input).some(key=>!['name','arguments'].includes(key)))throw new HttpError(400,'Provide {name,arguments}.');
        sendJson(res,200,await callTool(config,input.name,input.arguments??{},{transport:'http'}));return;
      }
      // Which board placements show the file at a standalone address (read-only).
      if(pathname==='/api/resource-places'&&method==='GET'){sendJson(res,200,await resourcePlaces(config,url.searchParams.get('url')||''));return;}
      if(pathname==='/api/highlights'&&method==='GET'){const input=Object.fromEntries(url.searchParams);if(input.limit!==undefined)input.limit=Number(input.limit);sendJson(res,200,await listHighlights(config,input));return;}
      // Live agent pickup (inbox --watch): long-polls up to 300 s; the actor counts as watching.
      if(pathname==='/api/inbox'&&method==='GET'){
        const actorId=url.searchParams.get('actor')||'agent',label=(url.searchParams.get('label')||'').replace(/\s+/g,' ').trim().slice(0,120),wait=Number(url.searchParams.get('wait')||0);
        if(!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(actorId)||!Number.isFinite(wait)||wait<0||wait>300)throw new HttpError(400,'Provide actor and a wait of 0–300 seconds.');
        const abort=new AbortController();res.once('close',()=>abort.abort());
        const result=await inbox.wait({actor:{id:actorId,...(label?{label}:{})},since:url.searchParams.get('since')||undefined,wait,signal:abort.signal});
        if(!res.destroyed)sendJson(res,200,result);return;
      }
      if(pathname==='/api/agents'&&method==='GET'){sendJson(res,200,inbox.presence());return;}
      if(pathname==='/api/feedback'&&method==='GET'){
        const input=Object.fromEntries(url.searchParams);
        for(const key of ['resolved','includeBodies','includeHistory','includeDeleted'])if(input[key]!==undefined){if(!['true','false'].includes(input[key]))throw new HttpError(400,`${key} must be true or false.`);input[key]=input[key]==='true';}
        if(input.limit!==undefined)input.limit=Number(input.limit);
        sendJson(res,200,await listFeedback(config,input));return;
      }
      if(pathname==='/api/search'&&method==='GET'){
        const input=Object.fromEntries(url.searchParams);for(const key of ['recursive','includeArchived','includeDeleted','body'])if(input[key]!==undefined){if(!['true','false'].includes(input[key]))throw new HttpError(400,`${key} must be true or false.`);input[key]=input[key]==='true';}if(input.limit!==undefined)input.limit=Number(input.limit);if(input.fields!==undefined)input.fields=input.fields.split(',');sendJson(res,200,await (input.view==='list'?listWorkspace:searchWorkspace)(config,input));return;
      }
      if(pathname==='/api/workspace'&&method==='GET'){const view=url.searchParams.get('view');if(view){sendJson(res,200,view==='header'?await workspaceHeader(config):await workspaceView(config,view,{covers:url.searchParams.get('covers')!=='0',changes:true}));return;}const workspace=await readWorkspace(config,{covers:url.searchParams.get('covers')!=='0'});sendJson(res,200,workspace?{...workspace,enabled:true}:{enabled:false,revision:0});return;}
      if(pathname==='/api/imports'&&method==='POST'){
        await checkWrite(req,server,config);
        const controller=new AbortController();
        const cancel=()=>{if(!res.writableEnded)controller.abort();};
        req.once('aborted',cancel);res.once('close',cancel);
        try{const {metadata,files}=await readImportRequest(req);sendJson(res,200,await applyFileImport(config,metadata,files,{signal:controller.signal}));}
        finally{req.off('aborted',cancel);res.off('close',cancel);}
        return;
      }
      if(pathname==='/api/documents'&&method==='POST'){await checkWrite(req,server,config);sendJson(res,200,await createDocument(config,await requestJson(req)));return;}
      const documentApi=/^\/api\/documents\/([^/]+)$/.exec(pathname);
      if(documentApi&&method==='PUT'){await checkWrite(req,server,config);sendJson(res,200,await saveDocument(config,documentApi[1],await requestJson(req)));return;}
      if(pathname==='/api/link-preview'&&method==='POST'){await checkWrite(req,server,config);const input=await requestJson(req);sendJson(res,200,await createLinkPreview(input?.url));return;}
      if(pathname==='/api/workspace/migrate'&&method==='POST'){await checkWrite(req,server,config);const input=await requestJson(req);if(!input||typeof input!=='object'||Array.isArray(input)||typeof input.dryRun!=='boolean')throw new HttpError(400,'Provide dryRun: true or false explicitly.');sendJson(res,200,await migrateLegacy(config,{dryRun:input.dryRun}));return;}
      if(pathname==='/api/operations'&&method==='POST'){await checkWrite(req,server,config);const operation=await requestJson(req);if(!operation||typeof operation!=='object'||Array.isArray(operation)||typeof operation.type!=='string')throw new HttpError(400,'Provide an operation object with type.');sendJson(res,200,await applyOperation(config,operation));return;}
      // Covers load from a document-like frame path; the older API path stays an alias.
      const thumbnail=/^\/(?:api\/items\/([^/]+)\/cover-thumbnail|frames\/items\/([^/]+)\/cover\.html)$/.exec(pathname);
      if(thumbnail&&method==='GET'){
        const item=await getItemSnapshot(config,decodeSegment(thumbnail[1]||thumbnail[2]),{versionStacks:false});
        if(item?.deletedAt||item?.archivedAt)throw new HttpError(404,'Item not found.');
        if(!item?.content?.resource||item.content.kind!=='html'||item.content.url)throw new HttpError(404,'Local HTML preview not found.');
        const file=await resolveResource(config,item.content.resource);
        const base=resourceUrl(item.content.resource).split('/').slice(0,-1).join('/')+'/';
        // Local render helpers run without access to the parent or storage.
        // Nested documents, forms, network APIs and remote assets stay off.
        // Strip metadata as well so a prototype's refresh cannot navigate a tile.
        const html=(await readFile(file.path,'utf8')).replace(/<meta\b[^>]*>/gi,'').replace(/<base\b[^>]*>/gi,'');
        res.writeHead(200,{...noStore,'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':"default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'self'; sandbox allow-scripts"});
        // A fixed ready signal lets the opaque-origin tile reveal itself only after a real load;
        // blocked, failed or timed-out frames stay invisible above their typed placeholder.
        const ready=`<script>addEventListener('load',function(){try{parent.postMessage({tinkaCoverReady:${JSON.stringify(item.id).replace(/</g,'\\u003c')}},'*')}catch(e){}})</script>`;
        res.end(/<head\b[^>]*>/i.test(html)?html.replace(/<head\b[^>]*>/i,head=>`${head}<base href="${base}">${ready}`):`<!doctype html><head><base href="${base}">${ready}</head>${html.replace(/<!doctype[^>]*>/i,'')}`);return;
      }
      const itemApi=/^\/api\/items\/([^/]+)(?:\/(review))?$/.exec(pathname);
      if(itemApi){
        const id=decodeSegment(itemApi[1]);
        if(method==='GET'&&!itemApi[2]){const item=await getItemSnapshot(config,id);if(!item)throw new HttpError(404,'Item not found.');sendJson(res,200,item);return;}
        if(method==='PATCH'&&itemApi[2]){await checkWrite(req,server,config);const input=await requestJson(req);if(!input||typeof input!=='object'||Array.isArray(input))throw new HttpError(400,'Provide a review object.');const {expectedRevision,operationId,patch,...fields}=input;sendJson(res,200,await applyOperation(config,{type:'review',itemId:id,patch:patch||fields,...(expectedRevision!==undefined?{expectedRevision}:{}),...(operationId?{operationId}:{})}));return;}
        throw new HttpError(405,'Method not allowed.');
      }
      if(pathname==='/api/boards'&&method==='GET'){sendJson(res,200,await boardCatalog(config));return;}
      // Real pictures of a large board's Tinkas (lib/pictures.mjs). Asking queues the missing ones.
      const pictureApi=/^\/api\/boards\/([^/]+)\/pictures$/.exec(pathname);
      if(pictureApi){
        if(method!=='POST')throw new HttpError(405,'Method not allowed.');
        await checkWrite(req,server,config);const input=await requestJson(req);
        if(!input||typeof input!=='object'||Array.isArray(input)||!['light','dark'].includes(input.appearance)||input.versions!==undefined&&(!input.versions||typeof input.versions!=='object'||Array.isArray(input.versions)))throw new HttpError(400,'Provide {appearance,versions?,quick?}.');
        const result=await pictures.want(decodeSegment(pictureApi[1]),{appearance:input.appearance,versions:input.versions||{},quick:input.quick===true});
        if(!result)throw new HttpError(404,'Board not found.');
        sendJson(res,200,result);return;
      }
      const api=/^\/api\/boards\/([^/]+)(?:\/(live|notes))?$/.exec(pathname);
      if(api){
        const id=decodeSegment(api[1]);
        const resource=api[2];
        if(resource==='notes'){
          const graph=await loadGraphBoard(config,id,{versionStacks:false});
          if(method==='GET'){
            if(graph){const notes=graph.legacy?.boardId?await readNotes((await loadBoard(config,id)).root):{};for(const item of Object.values(graph.items))if(item.legacy?.key)notes[item.legacy.key]=item.review;sendJson(res,200,notes);return;}
            const board=await loadBoard(config,id);sendJson(res,200,await readNotes(board.root));return;
          }
          if(method==='PUT'){
            await checkWrite(req,server,config);const notes=await requestJson(req);
            await withStore(config,async(_root,state)=>{
              if(state?.boards[id])throw new HttpError(409,'This board now uses canonical item review. Reload and use the item review endpoint.');
              const board=await loadBoard(config,id);await writeNotes(board.root,notes);
            },{create:true});
            sendJson(res,200,{saved:true});return;
          }
        }else if(method==='GET'){
          const graph=await loadGraphBoard(config,id,{versionStacks:resource!=='live'});
          if(graph){if(resource==='live'){const key=`workspace:${id}`;if(!live.has(key))live.set(key,createWorkspaceLiveState(config,id));sendJson(res,200,await live.get(key)());return;}// Dates read the whole workspace. Damage elsewhere in it must not close this board.
            const changes=url.searchParams.get('changes')==='0'?null:await boardChanges(config,id).catch(()=>null);
            sendJson(res,200,changes?{...graph,changes}:graph);return;}
          if(resource==='live'){
            if(!live.has(id))live.set(id,createLiveState(config,id));
            sendJson(res,200,await live.get(id)());return;
          }
          sendJson(res,200,boardResponse(await loadBoard(config,id)));return;
        }
        throw new HttpError(405,'Method not allowed.');
      }
      if(method!=='GET'&&method!=='HEAD')throw new HttpError(405,'Method not allowed.');
      if(pathname==='/'){await sendFile(req,res,publicRoot,'home.html');return;}
      const boardPage=/^\/boards\/([^/]+)\/?$/.exec(pathname);
      if(boardPage){const id=decodeSegment(boardPage[1]);if(!await loadGraphBoard(config,id,{versionStacks:false}))await boardDirectory(config.boardsRoot,id);await sendFile(req,res,publicRoot,'board.html');return;}
      if(pathname.startsWith('/app/')){await sendFile(req,res,publicRoot,safeRelative(pathname.slice('/app/'.length)));return;}
      const picture=/^\/pictures\/([^/]+)$/.exec(pathname);
      if(picture){
        if(!pictureFile(config,picture[1]))throw new HttpError(404,'Not found.');
        // The name carries the content's stamp, so the browser may keep it.
        await sendFile(req,res,await realpath(picturesRoot(config)).catch(()=>{throw new HttpError(404,'Not found.');}),picture[1],{cache:'private, max-age=31536000, immutable'});return;
      }
      const resourceFile=/^\/resources\/([^/]+)\/(.+)$/.exec(pathname);
      if(resourceFile){const resource=await resolveResource(config,{rootId:decodeSegment(resourceFile[1]),path:safeRelative(resourceFile[2])});await sendFile(req,res,resource.rootPath,path.relative(resource.rootPath,resource.path).split(path.sep).join('/'),{url});return;}
      const boardFile=/^\/boards\/([^/]+)\/files\/(.+)$/.exec(pathname);
      if(boardFile){const boardRoot=await boardDirectory(config.boardsRoot,decodeSegment(boardFile[1]));await sendFile(req,res,boardRoot,safeRelative(boardFile[2]),{url});return;}
      throw new HttpError(404,'Not found.');
    }catch(error){sendError(res,error);}
    finally{server.activeRequests.delete(task);settled();}
  }));
  server.activeRequests=new Set();
  server.pictures=pictures;server.pushHub=push;server.inboxWaiter=inbox;server.once('close',()=>push.close());
  return server;
}
export const SAME_PORT_RETRIES=40;
export const SAME_PORT_RETRY_MS=50;
export async function listen(config,{port=config.port,persist=false,samePortRetries=SAME_PORT_RETRIES,samePortRetryMs=SAME_PORT_RETRY_MS,updates,runtimeToken}={}){
  const automatic=persist&&config.portMode==='auto';
  const candidates=automatic?portCandidates(port):[port];
  for(const candidate of candidates){
    const maxAttempts=candidate===port?Math.max(1,1+samePortRetries):1;
    for(let attempt=0;attempt<maxAttempts;attempt++){
      const server=createAppServer(config,{runtimeToken,...(updates?{updates}:{})});
      try{
        await new Promise((resolve,reject)=>{
          const failed=error=>{server.off('listening',ready);reject(error);};
          const ready=()=>{server.off('error',failed);resolve();};
          server.once('error',failed);server.once('listening',ready);
          // SERVER-HOSTING PATCH (divinearts fork): bind host comes from
          // TINKA_BIND_HOST (default unchanged: loopback only).
          server.listen(candidate,process.env.TINKA_BIND_HOST||'127.0.0.1');
        });
        if(persist)await savePort(config,server.address().port);
        if(candidate!==port)server.portChange={from:port,to:server.address().port};
        return server;
      }catch(error){
        if(server.listening)await closeAppServer(server);
        if(error.code!=='EADDRINUSE')throw error;
        if(attempt+1<maxAttempts){
          if(samePortRetryMs>0)await new Promise(resolve=>setTimeout(resolve,samePortRetryMs));
          continue;
        }
        if(!automatic)throw new Error(`Port ${candidate} is already in use. This instance has a fixed port; choose another in its config. No other process was changed.`);
      }
    }
  }
  throw new Error(`No free port after ${PORT_ATTEMPTS} attempts (saved port ${port}, then random ports in ${PORT_MIN}–${PORT_MAX}). No other process was changed. Retry start or choose another port in this project's config.`);
}
if(process.argv[1]&&await realpath(path.resolve(process.argv[1])).catch(()=>null)===fileURLToPath(import.meta.url)){
  try{
    const {main}=await import('./cli.mjs');
    process.stdout.write(`${await main(['serve',...process.argv.slice(2)])}\n`);
  }catch(error){process.stderr.write(`${error.message}\n`);process.exitCode=1;}
}
