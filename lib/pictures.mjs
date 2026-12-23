import {createHash} from 'node:crypto';
import {mkdtemp,open as openFile,readdir,readFile,rename,rm,stat,utimes,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {findBrowser,openHeadless} from './overview.mjs';
import {getBoardSnapshot} from './workspace.mjs';
import {buildWorkspaceLiveState} from './live.mjs';
import {resolveResourceFromMetadata,resourceUrl} from './resources.mjs';

// Small real pictures of page and image Tinkas, so a large board can show every
// Tinka's look without running every page. Each is rendered from the same page the
// card shows, by the browser `item shot` already uses, and named by the item's live
// stamp, so a changed file gets a new picture. They are a rebuildable cache on this
// machine, beside the local config: never in Git, a board folder or a release.
// Without a browser to render with there are no pictures and boards stay live.
//   <slot>-<stamp>-320|1024.webp  the pictures; slot: item, version, size and appearance
//   <slot>-<stamp>-blank|full.webp  empty: keep the live page, or the original image
//   <slot>-<stamp>-files.json  the files outside the page's own folder that it loaded
export const PICTURE_WIDTHS=[320,1024];
const VERSION=1,WORKERS=2,IDLE=5000,REPEAT=30000,PAGE_LIMIT=20000,MAX_HEIGHT=2400,MAX_BYTES=400*1024*1024,MAX_CRASHES=2;
const NAME=/^([a-f0-9]{16})-([a-f0-9]{16})-(?:(320|1024|blank|full)\.webp|(files)\.json)$/;
const fileName=(slot,stamp,size)=>`${slot}-${stamp}-${size}.${size==='files'?'json':'webp'}`;
// The folder's own .gitignore, which also says Tinka made it.
const MARK='# Tinka board pictures: a cache Tinka made and may delete.\n*\n';
const GONE=/exited|EPIPE|Could not start/;
const short=(...parts)=>createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0,16);
const usable=ref=>ref&&typeof ref.rootId==='string'&&typeof ref.path==='string';
export const picturesRoot=config=>path.join(path.dirname(config.configPath),'tinka-pictures');
export const pictureFile=(config,name)=>NAME.test(name)&&name.endsWith('.webp')?path.join(picturesRoot(config),name):null;

// What a placement's card shows, or null when it stays as it is: documents are edited
// and marked in place, and remote pages, video, PDF and vector images keep their own view.
export function pictureSource(item,placement,{live,appearance='light',versionId}={}){
  if(!item||item.deletedAt||placement.presentation?.mode==='icon'||['reserved','building'].includes(item.build?.state))return null;
  const versions=item.versionStack?.versions||[];
  const version=versions.find(v=>v.id===versionId)||versions.find(v=>v.id===item.versionStack?.defaultId)||null;
  const stamp=version?live?.versionRevisions?.[version.id]:live?.revision;
  if(!stamp)return null;
  const image=!version&&usable(item.preview?.resource)?item.preview.resource:item.content?.kind==='image'&&usable(item.content.resource)?item.content.resource:null;
  if(image){
    if(!/\.(?:png|jpe?g|webp|gif|avif)$/i.test(image.path))return null;
    return {kind:'image',version:resourceUrl(image),slot:short(VERSION,'image',item.id,image.rootId,image.path),stamp:short(stamp),url:resourceUrl(image).slice(1),resource:image};
  }
  if(!version&&item.preview?.url||item.content?.kind!=='html'||!item.content.resource||item.content.url)return null;
  const {width=1000,height=720}=placement.presentation?.viewport||{};
  const params=new URLSearchParams({item:item.id,theme:'paper',scale:'100',...(version?{variant:version.id}:{}),v:stamp});
  return {kind:'page',version:version?.id||'',slot:short(VERSION,'page',item.id,version?.id||'',width,height,appearance),stamp:short(stamp),url:`app/item.html?${params}`,width,height,appearance,resource:item.content.resource};
}
// An image that moves: a GIF, or a WebP, AVIF or PNG whose first bytes say so.
export function moves(name,bytes){
  const text=bytes.toString('latin1'),data=text.indexOf('IDAT');
  return /\.gif$/i.test(name)||text.slice(8,16)==='WEBPVP8X'&&(bytes[20]&2)>0||text.slice(4,12)==='ftypavis'||text.slice(1,4)==='PNG'&&text.includes('acTL')&&(data<0||text.indexOf('acTL')<data);
}

// Page-side scripts. A card's page holds the prototype in a frame of its own, so
// readiness looks inside same-origin frames too.
const LOADED=`(()=>{const ready=(d,n)=>d.readyState==='complete'&&[...d.images].every(i=>i.complete||i.loading==='lazy')&&[...d.querySelectorAll('iframe')].every(f=>{let c=null;try{c=f.contentDocument;}catch{}return !c||n>2||(c.URL!=='about:blank'||!f.getAttribute('src'))&&ready(c,n+1);});
return ready(document,0)&&!/Loading item/.test(document.body?.textContent||'');})()`;
const BLANK=data=>`(async()=>{const b=await createImageBitmap(await(await fetch('data:image/webp;base64,${data}')).blob());const c=new OffscreenCanvas(64,64),x=c.getContext('2d');x.drawImage(b,0,0,64,64);const d=x.getImageData(0,0,64,64).data;let lo=255,hi=0;for(let i=0;i<d.length;i++)if(i%4!==3){lo=Math.min(lo,d[i]);hi=Math.max(hi,d[i]);}return hi-lo<12;})()`;
const SHRINK=(url,widths,still)=>`(async()=>{const r=await fetch(${JSON.stringify(url)});if(!r.ok)throw Error('missing');const blob=await r.blob(),full=await createImageBitmap(blob),out={};
for(const size of ${JSON.stringify(widths)}){if(full.width<size*1.25&&!(${!!still}&&size===${Math.min(...widths)}))continue;const w=Math.min(size,full.width),h=Math.max(1,Math.round(full.height*w/full.width)),s=await createImageBitmap(full,{resizeWidth:w,resizeHeight:h,resizeQuality:'high'}),c=new OffscreenCanvas(w,h);c.getContext('2d').drawImage(s,0,0);s.close();
const a=new Uint8Array(await(await c.convertToBlob({type:'image/webp',quality:.82})).arrayBuffer());let t='';for(let i=0;i<a.length;i+=8192)t+=String.fromCharCode(...a.subarray(i,i+8192));out[size]=btoa(t);}full.close();return out;})()`;
// Every local file the page and its same-origin frames loaded, as /resources/ROOT/PATH.
const USED=`(()=>{const out=new Set(),walk=(w,n)=>{try{out.add(w.location.pathname);for(const e of w.performance.getEntriesByType('resource')){const u=new URL(e.name);if(u.origin===location.origin)out.add(u.pathname);}if(n<4)for(let i=0;i<w.frames.length;i++)walk(w.frames[i],n+1);}catch{}};walk(window,0);return [...out].filter(p=>p.startsWith('/resources/')).slice(0,500);})()`;
// The ones outside the page's own folder; its live stamp already covers that folder.
export function outsideFiles(source,paths){
  const own=path.posix.dirname(source.resource.path),refs=[];
  for(const address of paths||[]){
    try{const [rootId,...rest]=address.split('/').slice(2).map(decodeURIComponent),file=rest.join('/');
      if(rootId&&file&&!(rootId===source.resource.rootId&&(own==='.'||file.startsWith(`${own}/`))))refs.push([rootId,file]);}catch{}
  }
  return refs.sort((a,b)=>a.join('/')<b.join('/')?-1:1);
}
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));

export async function renderPicture(call,base,source){
  const evaluate=async expression=>{const r=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw new Error('The picture script failed.');return r.result?.value;};
  if(source.kind==='image'){
    await call('Page.navigate',{url:`${base}api/config`});
    const files=await evaluate(SHRINK(`/${source.url}`,PICTURE_WIDTHS,source.moving));
    // A moving image that starts empty has no still worth showing.
    return {files:source.moving&&files[320]&&await evaluate(BLANK(files[320]))?{}:files};
  }
  const {width,height}=source,until=Date.now()+PAGE_LIMIT;
  await call('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
  await call('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:source.appearance}]});
  const navigation=await call('Page.navigate',{url:`${base}${source.url}`});
  if(navigation.errorText)throw new Error(navigation.errorText);
  while(!await evaluate(LOADED).catch(()=>false)&&Date.now()<until)await pause(100);
  const capture=async wide=>(await call('Page.captureScreenshot',{format:'webp',quality:82,clip:{x:0,y:0,width,height,scale:Math.min(wide/width,MAX_HEIGHT/height)}})).data;
  // Pages often fill in after they load. Wait until two pictures in a row match; a
  // page that never holds still is taken as it stands, one that stays empty is not.
  const [small,large]=PICTURE_WIDTHS,settle=Math.min(until,Date.now()+6000);
  let data=await capture(small),still=false,blank=true;
  while(!(still&&!blank)&&Date.now()<settle){
    await pause(still?600:350);
    const next=await capture(small);still=next===data;data=next;
    if(still)blank=await evaluate(BLANK(data));
  }
  if(!still)blank=await evaluate(BLANK(data));
  const files=blank?null:{[small]:data,[large]:await capture(large)},used=await evaluate(USED);
  return blank?{blank,used}:{files,used};
}

export function createPictureService(config,{base,find=findBrowser,open=openHeadless,render=renderPicture,now=Date.now}={}){
  const root=picturesRoot(config),queue=new Map(),failed=new Set(),making=new Set(),answers=new Map(),again=new Set(),used=new Map(),moving=new Map();
  // An item whose files keep changing: its first change is pictured at once, later ones at
  // most every REPEAT ms, and the newest version always replaces an older one still queued.
  const tried=new Set(),redone=new Map();
  // Which slots were finished since the folder was read: what was read about them is out of date.
  const ended=new Map();let count=0;
  const heldFor=slot=>Math.max(0,(redone.get(slot)??-Infinity)+REPEAT-now());
  let browser=null,executable,active=0,crashes=0,idle=null,closed=false;
  const supported=()=>executable===undefined?find().catch(()=>null).then(value=>executable=value):executable;
  // slot -> {stamp -> Set(sizes)}, read from the folder each time, so a picture somebody deleted
  // is made again. null: a folder of this name is here that Tinka did not make; it is left alone.
  async function index(){
    let names;const map=new Map();
    try{names=await readdir(root);}catch(error){return error.code==='ENOENT'?map:null;}
    if(await readFile(path.join(root,'.gitignore'),'utf8').catch(()=>'')!==MARK)return await stat(root).then(()=>null,()=>map);
    for(const name of names){
      const m=NAME.exec(name);if(!m)continue;
      const [,slot,stamp]=m;if(!map.has(slot))map.set(slot,new Map());
      const stamps=map.get(slot);if(!stamps.has(stamp))stamps.set(stamp,new Set());
      stamps.get(stamp).add(m[3]||m[4]);
    }
    // 320 is written last, so a picture cut short by a crash does not count.
    for(const stamps of map.values())for(const [stamp,sizes] of stamps)if(!['320','blank','full'].some(size=>sizes.has(size)))stamps.delete(stamp);
    return map;
  }
  // Made under another name first, so the folder never exists without its mark.
  async function ensureFolder(){
    if(await stat(root).catch(()=>null)){if(!await index())throw new Error('The pictures folder is not Tinka\'s.');return;}
    const fresh=await mkdtemp(`${root}-`);
    try{await writeFile(path.join(fresh,'.gitignore'),MARK);await rename(fresh,root);}
    catch(error){await rm(fresh,{recursive:true,force:true});if(!await index())throw error;}
  }
  // The live stamp covers a page's own folder. Files it loaded from elsewhere (a shared style
  // sheet, a kit) are noted with its picture and add their state to the picture's stamp.
  function filesOf(slot,stamp,sizes){
    if(!sizes.has('files'))return [];
    const key=`${slot}-${stamp}`;
    if(!used.has(key))used.set(key,readFile(path.join(root,fileName(slot,stamp,'files')),'utf8').then(JSON.parse).catch(()=>[]));
    return used.get(key);
  }
  function fileState([rootId,file],roots,states){
    const key=`${rootId}/${file}`;
    if(!states.has(key))states.set(key,resolveResourceFromMetadata(config,{rootId,path:file},roots).then(found=>stat(found.path)).then(s=>({changed:s.ctimeMs,state:[key,s.size,s.mtimeMs,s.ctimeMs,s.ino]}),()=>({changed:0,state:[key,'missing']})));
    return states.get(key);
  }
  const stampOf=async(source,files,states)=>files.length?short(source.stamp,(await Promise.all(files.map(file=>fileState(file,source.roots,states)))).map(file=>file.state)):source.stamp;
  async function save(source,result,started){
    const files=outsideFiles(source,result.used),states=new Map();
    let stamp=await stampOf(source,files,states);
    // One of them changed while the picture was made: a stamp nothing matches has it made again.
    for(const file of await Promise.all(states.values()))if(file.changed>=started){stamp=short(stamp,started);break;}
    await ensureFolder();
    const write=async(size,data)=>{const file=path.join(root,fileName(source.slot,stamp,size));await writeFile(`${file}.tmp`,data);await rename(`${file}.tmp`,file);};
    if(files.length){await write('files',JSON.stringify(files));used.set(`${source.slot}-${stamp}`,files);}
    // "full": the original is already small enough. "blank": keep the live page.
    const pictures=result.blank?{blank:''}:Object.keys(result.files).length?result.files:{full:''};
    for(const [size,data] of Object.entries(pictures).reverse())await write(size,Buffer.from(data,'base64'));
    for(const name of await readdir(root)){const m=NAME.exec(name);if(m?.[1]===source.slot&&m[2]!==stamp){used.delete(`${m[1]}-${m[2]}`);await rm(path.join(root,name),{force:true});}}
  }
  // Pictures of boards nobody opens any more go first once the folder is large.
  async function prune(){
    if(!await index())return;
    const pictures=new Map();let total=0;
    for(const name of await readdir(root).catch(()=>[])){
      const m=NAME.exec(name),s=m&&await stat(path.join(root,name)).catch(()=>null);if(!s)continue;
      const key=`${m[1]}-${m[2]}`,entry=pictures.get(key)||{names:[],size:0,at:0};
      entry.names.push(name);entry.size+=s.size;entry.at=Math.max(entry.at,s.mtimeMs);total+=s.size;pictures.set(key,entry);
    }
    for(const entry of [...pictures.values()].sort((a,b)=>a.at-b.at)){if(total<=MAX_BYTES)break;for(const name of entry.names)await rm(path.join(root,name),{force:true});total-=entry.size;}
  }
  // Every browser that was opened is closed once, a crashed one too: its profile is on disk.
  const ending=new Map();
  function shut(opened){
    if(!ending.has(opened))ending.set(opened,opened.then(b=>b.close()).catch(()=>{}).finally(()=>ending.delete(opened)));
    return ending.get(opened);
  }
  async function stop(){const opened=browser;browser=null;if(opened)await shut(opened);}
  async function work(){
    active++;
    let tab=null,own=null;
    try{
      while(queue.size&&!closed){
        // Pages first: they cost a board the most while they have no picture.
        const [slot,source]=[...queue].find(([,entry])=>entry.kind==='page')||queue.entries().next().value;queue.delete(slot);making.add(slot);
        let limit;
        try{
          if(tried.has(slot)||(await index())?.get(slot)?.size)redone.set(slot,now());
          tried.add(slot);
          const started=Date.now(),late=new Promise((_resolve,reject)=>{limit=setTimeout(()=>reject(new Error('late')),PAGE_LIMIT+8000);});
          const rendering=(async()=>{
            if(closed||crashes>MAX_CRASHES)throw new Error('closed');
            if(!tab){own=browser??=open(executable);tab=await (await own).page();}
            return render(tab.call,base(),source);
          })();rendering.catch(()=>{});
          await save(source,await Promise.race([rendering,late]),started);
          crashes=0;
        }catch(error){
          // A browser that went away, or never gave a tab. The other worker may have replaced it already.
          const crashed=!!own&&(!tab||GONE.test(error.message));
          void tab?.close();tab=null;
          if(crashed){if(browser===own){browser=null;crashes++;}void shut(own);}
          // The page being drawn then gets one more try; any other failure stays live.
          if(crashed&&!closed&&crashes<=MAX_CRASHES&&!again.has(source.key)){again.add(source.key);if(!queue.has(slot))queue.set(slot,source);}else failed.add(source.key);
          if(crashes>MAX_CRASHES)queue.clear();
        }
        finally{clearTimeout(limit);making.delete(slot);ended.set(slot,++count);}
      }
      await tab?.close();
    }finally{active--;if(!active){await prune().catch(()=>{});clearTimeout(idle);idle=setTimeout(()=>{if(!active)void stop();},IDLE);idle.unref?.();}}
  }
  async function isMoving(source){
    const key=`${source.slot}-${source.stamp}`;
    if(!moving.has(key))moving.set(key,(async()=>{
      const {path:file}=await resolveResourceFromMetadata(config,source.resource,source.roots),handle=await openFile(file);
      try{const {buffer,bytesRead}=await handle.read(Buffer.alloc(512),0,512,0);return moves(file,buffer.subarray(0,bytesRead));}finally{await handle.close();}
    })().catch(()=>false));
    return moving.get(key);
  }
  const widthsOf=sizes=>PICTURE_WIDTHS.filter(width=>sizes?.has(String(width)));
  const none={supported:false,pending:0,pictures:{}};
  return {
    // The pictures a board can show now; missing ones are queued, never waited for. `waiting` names
    // the placements whose first picture is on its way; one in neither list has none to come.
    async want(boardId,{appearance='light',versions={},quick=false}={}){
      if(process.env.TINKA_PICTURES==='off'||!await supported())return none;
      const asOf=count,map=await index();if(!map)return none;
      const answer=`${boardId}/${appearance}`;
      if(quick&&answers.has(answer)){
        // The last answer, as far as its pictures are still there.
        const last=answers.get(answer),pictures={};
        for(const [id,picture] of Object.entries(last.pictures)){
          const [slot,stamp]=picture.name.split('-'),stamps=map.get(slot),[name,sizes]=stamps?.has(stamp)?[stamp,stamps.get(stamp)]:[...(stamps||[])].at(-1)||[],widths=widthsOf(sizes);
          if(widths.length)pictures[id]={...picture,name:`${slot}-${name}`,widths};
        }
        return {...last,pictures};
      }
      const board=await getBoardSnapshot(config,boardId);
      if(!board)return null;
      const live=await buildWorkspaceLiveState(config,boardId,{board}),pictures={},waiting={},states=new Map();
      let pending=0,wait=Infinity;
      const today=new Date(),day=today-86400000;
      for(const placement of board.placements){
        if(placement.removedAt||placement.deletedAt||placement.archivedAt)continue;
        const item=board.items[placement.itemId],source=pictureSource(item,placement,{live:live.items[placement.itemId],appearance,versionId:versions[placement.id]});
        if(!source)continue;
        source.roots=board.resourceRoots;source.moving=source.kind==='image'&&await isMoving(source);
        let expected=source.stamp,shown=null;
        for(const [stamp,sizes] of map.get(source.slot)||[]){
          expected=await stampOf(source,await filesOf(source.slot,stamp,sizes),states);shown={stamp,sizes};
          if(stamp===expected)break;
        }
        source.key=`${source.slot}-${expected}`;
        const busy=making.has(source.slot)||(ended.get(source.slot)||0)>asOf,ready=shown?.stamp===expected&&!busy;
        let due=false;
        if(ready)queue.delete(source.slot);
        else if(!failed.has(source.key)&&crashes<=MAX_CRASHES){
          const held=busy?0:heldFor(source.slot);due=true;pending++;wait=Math.min(wait,held);
          if(!closed&&!held&&!busy)queue.set(source.slot,source);
        }
        // While a changed file's picture is made, its last one stands in; if that failed, nothing does.
        const widths=ready||due?widthsOf(shown?.sizes):[];
        if(widths.length)pictures[placement.id]={kind:source.kind,...(source.version?{version:source.version}:{}),name:`${source.slot}-${shown.stamp}`,widths,...(source.moving?{moving:true}:{}),...(ready?{}:{stale:true})};
        else if(due)waiting[placement.id]=source.version||'';
        if(ready){const files=[...shown.sizes].map(size=>path.join(root,fileName(source.slot,shown.stamp,size)));void stat(files[0]).then(s=>{if(s.mtimeMs<day)for(const file of files)void utimes(file,today,today).catch(()=>{});}).catch(()=>{});}
      }
      if(queue.size&&!closed){clearTimeout(idle);while(active<Math.min(WORKERS,queue.size+active))void work();}
      // again: every missing picture is being held back, so there is nothing to ask for until then.
      const result={supported:crashes<=MAX_CRASHES,pending,...(pending&&wait?{again:wait}:{}),pictures,...(pending?{waiting}:{})};
      answers.set(answer,result);
      return result;
    },
    status:()=>({queued:queue.size,active:making.size,failed:failed.size}),
    async close(){closed=true;queue.clear();clearTimeout(idle);await stop();await Promise.all(ending.values());}
  };
}
