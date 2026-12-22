// When did the files behind each Tinka last change? Agents rewrite HTML, scripts, styles
// and images directly, without telling Tinka. File times answer that, except that a
// clone, copy or pull resets them: Tinka's own metadata files are the witness for that.
// Reads only; nothing here is stored.
import {lstat,readFile,readdir,realpath} from 'node:fs/promises';
import path from 'node:path';
import {isInside} from './paths.mjs';
import {workspaceRoot} from './store.mjs';
import {COPY_MS} from './changes.mjs';

const NEAR_COPY_MS=60e3,SAME_WRITE_MS=1000,MAX_FILES=64,MAX_DEPTH=8,MAX_PARSE=2_000_000,MAX_FAMILY=128,BATCH=64;
const READABLE=/\.(?:html?|css|[cm]?js|svg)$/i,PAGE=/\.html?$/i,VERSION=/^(.+)-v\d+(\.html)$/i;
// What a file loads, kept while its size and time stay the same.
const references=new Map(),directories=new Map();
function remember(map,key,value){map.set(key,value);if(map.size>20000)map.delete(map.keys().next().value);return value;}

// The disk time of a row's own metadata file, from its discovery stamp.
const documentTime=row=>Number(String(row._sourceStamp||'').split(':')[3]||0)/1e6;
async function contained(file,root){
  const actual=await realpath(file);
  return isInside(root,actual)&&!path.relative(root,actual).split(path.sep).some(part=>part.startsWith('.'))?actual:null;
}
async function inBatches(values,action){for(let i=0;i<values.length;i+=BATCH)await Promise.all(values.slice(i,i+BATCH).map(action));}

// Every repeat below must stop at its own opening sign or be the only one in its place:
// a page of "<a <a <a" or of spaces must not take time that grows with its square.
function parseReferences(text,file,rootPath,rootId){
  const found=new Set(),pattern=/<a\b[^<>]*>|\b(src|href)\s*=\s*["']([^"']+)["']|\burl\(\s*["']?([^\s"')]+)|\b(?:from|import)\s*(?:\(\s*)?["']([^"']+)["']/gi;
  for(const match of text.matchAll(pattern)){
    const value=match[2]||match[3]||match[4];
    if(!value||/^(?:[a-z][\w+.-]*:|\/\/|#)/i.test(value))continue; // whole <a> tags are consumed: links are not loaded
    let local;try{local=decodeURIComponent(value.split(/[?#]/)[0]);}catch{continue;}
    if(!local||local.includes('\\')||local.includes('\0'))continue;
    let target;
    if(local.startsWith('/')){
      const prefix=`/resources/${encodeURIComponent(rootId)}/`;
      if(!local.startsWith(prefix))continue;
      target=path.join(rootPath,local.slice(prefix.length));
    }else target=path.join(path.dirname(file),local);
    if(match[1]?.toLowerCase()==='href'&&PAGE.test(target))continue;
    if(isInside(rootPath,target)&&!path.relative(rootPath,target).split(path.sep).some(part=>part.startsWith('.')))found.add(target);
  }
  return [...found];
}

// index: discovery rows. Returns {dates: Map itemId -> {at}, revisions: Map "root path" -> "size-mtime"}.
export async function fileDates(config,resourceRoots,index){
  const roots=new Map(),stats=new Map(),metadataRoot=workspaceRoot(config);
  const rootPath=id=>{
    if(!roots.has(id))roots.set(id,resourceRoots?.[id]?realpath(path.resolve(metadataRoot,resourceRoots[id].path)).catch(()=>null):Promise.resolve(null));
    return roots.get(id);
  };
  const statOf=(file,root)=>{
    if(!stats.has(file))stats.set(file,(async()=>{
      // Any part of the path can be a link, so judge where the whole path really leads.
      const actual=await contained(file,root),info=actual&&await lstat(actual);
      return info?.isFile()?{actual,mtime:info.mtimeMs,size:info.size}:null;
    })().catch(()=>null));
    return stats.get(file);
  };
  const loads=async(file,root,rootId)=>{
    const info=await statOf(file,root);if(!info||info.size>MAX_PARSE||!READABLE.test(file))return [];
    const key=`${rootId}\0${root}\0${file}`,stamp=`${info.size}:${info.mtime}`,known=references.get(key);
    if(known?.stamp===stamp)return known.files;
    let files=[];try{files=parseReferences(await readFile(info.actual,'utf8'),file,root,rootId);}catch{return [];}
    remember(references,key,{stamp,files});return files;
  };
  const family=async(file,root)=>{
    const match=VERSION.exec(path.basename(file));if(!match)return [];
    const folder=path.dirname(file);
    let info;try{const actual=folder===root?root:await contained(folder,root);if(!actual)return [];info=await lstat(actual);}catch{return [];}
    let known=directories.get(folder);
    if(known?.stamp!==info.mtimeMs){try{known=remember(directories,folder,{stamp:info.mtimeMs,names:(await readdir(folder)).filter(name=>VERSION.test(name))});}catch{return [];}}
    const names=known.names.filter(name=>{const other=VERSION.exec(name);return other[1]===match[1]&&other[2]===match[2];});
    // As in version-stacks.mjs: a larger set is not a version family.
    return names.length>MAX_FAMILY?[]:names.map(name=>path.join(folder,name));
  };

  // Tinka's boards per item: a support file whose users share no board is a library.
  const placedOn=new Map();
  for(const board of Object.values(index.boards))for(const p of board.placements){if(!placedOn.has(p.itemId))placedOn.set(p.itemId,new Set());placedOn.get(p.itemId).add(board.id);}
  const own=new Map(),support=new Map(),users=new Map(),revisions=new Map();
  await inBatches(Object.values(index.items).filter(item=>!item.deleted&&item.files?.length),async item=>{
    const mine=new Set(),loaded=new Set();
    for(const ref of item.files){
      const root=await rootPath(ref.rootId);if(!root)continue;
      const file=path.join(root,ref.path);if(!isInside(root,file))continue;
      mine.add(file);
      const info=await statOf(file,root);if(info)revisions.set(`${ref.rootId} ${ref.path}`,`${info.size}-${Math.round(info.mtime)}`);
      if(!PAGE.test(file))continue;
      for(const sibling of await family(file,root)){mine.add(sibling);await statOf(sibling,root);}
      const visited=new Set([file]);let level=[file];
      for(let depth=0;depth<MAX_DEPTH&&level.length&&visited.size<MAX_FILES;depth++){
        const next=[];
        for(const from of level)for(const target of await loads(from,root,ref.rootId)){
          if(visited.has(target)||visited.size>=MAX_FILES)continue;
          visited.add(target);next.push(target);await statOf(target,root);
        }
        level=next;
      }
      visited.delete(file);for(const target of visited)loaded.add(target);
    }
    own.set(item.id,mine);support.set(item.id,loaded);
    if(placedOn.has(item.id))for(const file of loaded){if(!users.has(file))users.set(file,[]);users.get(file).push(item.id);}
  });
  const library=new Set();
  for(const [file,ids] of users)if(ids.length>1&&![...placedOn.get(ids[0])].some(board=>ids.every(id=>placedOn.get(id).has(board))))library.add(file);

  // A metadata file Tinka did not write itself marks a clone, copy or pull. File times
  // from the same minute say when the copy was made, not when the work was done.
  // Archiving in 1.18 and earlier also rewrote a board without a stamp; the archived
  // Tinka, stamped in that same instant, shows that the write was Tinka's own.
  let copies=[];const written=[];
  for(const collection of ['items','boards'])for(const row of Object.values(index[collection])){
    const diskTime=documentTime(row);
    if(diskTime)(Math.abs(diskTime-row.lastWrite)>COPY_MS?copies:written).push(diskTime);
    if(row.copied)copies.push(row.copied);
  }
  const near=(sorted,at,within)=>{let low=0,high=sorted.length;while(low<high){const middle=(low+high)>>1;if(sorted[middle]<at-within)low=middle+1;else high=middle;}return low<sorted.length&&sorted[low]<=at+within;};
  written.sort((a,b)=>a-b);copies=copies.filter(at=>!near(written,at,SAME_WRITE_MS)).sort((a,b)=>a-b);
  const copied=at=>near(copies,at,NEAR_COPY_MS);
  const latest=Date.now()+60e3,resolved=new Map(await Promise.all([...stats].map(async([file,info])=>[file,await info]))),dates=new Map();
  for(const [id,files] of own){
    let at=0;
    for(const file of [...files,...[...support.get(id)].filter(file=>!library.has(file))]){
      const info=resolved.get(file);
      if(info&&info.mtime>at&&info.mtime<latest&&!copied(info.mtime))at=info.mtime;
    }
    if(at)dates.set(id,{at});
  }
  return {dates,revisions};
}
