import path from 'node:path';
import {readFile,realpath,stat} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {resolveResourceFromMetadata} from './resources.mjs';
import {treeRevision} from './revisions.mjs';
import {isInside} from './paths.mjs';
import {isDrawingColor,isHexDrawingColor} from '../public/drawing-palette.js';

function remotePreview(value) {
  try { const url = new URL(value); return ["http:","https:"].includes(url.protocol) && !url.username && !url.password ? url.href : null; } catch { return null; }
}

// A representation of the current contents, never stored as board metadata.
// Do not descend into board-only children: four tiles means at most four frames.
export function boardCovers(boards, items, ids = Object.keys(boards)) {
  const result = {};
  for (const id of new Set(ids)) {
    const board = boards[id], owner = items[board?.ownerItemId];
    if (!board || !owner || owner.deletedAt) continue;
    const byId = new Map(board.placements.map(p => [p.id, p]));
    const order = [...new Set([...(board.reviewOrder || []), ...byId.keys()])];
    const placements = order.map(id => byId.get(id)).filter(p => p && !p.removedAt && !p.archivedAt && !p.deletedAt && items[p.itemId] && !items[p.itemId].deletedAt && !items[p.itemId].archivedAt);
    const tiles = placements.slice(0, 4).map(p => {
      const item = items[p.itemId], content = item.content;
      const available = !['building', 'reserved'].includes(item.build?.state);
      const resource = available && (item.preview?.resource || (['image', 'html', 'pdf'].includes(content?.kind) && !content.url ? content.resource : null));
      const url = available && !resource ? remotePreview(item.preview?.url) : null;
      return {id:p.id, itemId:item.id, title:item.title, kind:resource ? (item.preview?.resource || content.kind === 'image' ? 'image' : content.kind) : url ? 'image' : 'text',
        ...(resource ? {resource} : url ? {url,revision:'external'} : {}), text:item.preview?.text || content?.text || item.title,
        board:!!item.childBoardId, viewport:p.presentation?.viewport || {width:1000,height:content?.kind==='pdf'&&!item.preview?.resource?1414:720}};
    });
    result[id] = {count:placements.length, tiles, ...miniature(board, items, placements, tiles)};
  }
  return result;
}

// A miniature of the board: tiles at their real relative positions and sizes,
// region tints, type and saved previews. It is response data only, bounded so a
// Home page stays light: at most 60 tiles, 24 regions, 8 images and 4 live HTML
// thumbnails per board (the largest ones), decided here rather than per client.
const MINI_TILES = 60, MINI_IMAGES = 8, MINI_FRAMES = 4;
function miniature(board, items, placements, tiles) {
  const geometry = p => [p.x, p.y, p.width, p.height].every(Number.isFinite) && p.width > 0 && p.height > 0;
  const placed = placements.filter(geometry);
  if (!placed.length) return {};
  const regions = (board.regions || (board.decorations || []).filter(d => d?.type === 'region' && geometry(d)).slice(0, 24)
    .map(d => ({x:d.x, y:d.y, width:d.width, height:d.height, ...(isDrawingColor(d.color) ? {color:d.color} : {}), ...(d.shape ? {shape:String(d.shape)} : {}), ...(d.container ? {container:true} : {}), text:String(d.text || '').trim().split('\n')[0].slice(0, 60)})))
    .filter(geometry);
  // Keep the largest tiles, listed in review order (stacking travels separately as z).
  const largest = new Set([...placed].sort((a, b) => b.width * b.height - a.width * a.height).slice(0, MINI_TILES));
  const chosen = placed.filter(p => largest.has(p));
  const all = [...chosen, ...regions];
  const left = Math.min(...all.map(r => r.x)), top = Math.min(...all.map(r => r.y));
  const width = Math.max(...all.map(r => r.x + r.width)) - left, height = Math.max(...all.map(r => r.y + r.height)) - top;
  // Decide which tiles get a preview: the largest image and HTML tiles first.
  const candidate = p => {
    const item = items[p.itemId], content = item.content;
    const available = !['building', 'reserved'].includes(item.build?.state);
    const local = available && (item.preview?.resource || (['image', 'html'].includes(content?.kind) && !content.url ? content.resource : null));
    const kind = local ? (item.preview?.resource || content.kind === 'image' ? 'image' : 'html') : null;
    const remote = available && !local ? remotePreview(item.preview?.url) : null;
    if (p.presentation?.mode === 'icon') return null;
    return remote ? {kind:'image', url:remote, revision:'external'} : kind === 'image' ? {kind:'image', resource:local} : kind === 'html' ? {kind:'html', resource:local, viewport:p.presentation?.viewport || {width:1000, height:720}} : null;
  };
  const previews = new Map();
  let images = 0, frames = 0;
  for (const p of [...chosen].sort((a, b) => b.width * b.height - a.width * a.height)) {
    const preview = candidate(p);
    if (preview?.kind === 'image' && images < MINI_IMAGES) { images++; previews.set(p.id, preview); }
    else if (preview?.kind === 'html' && frames < MINI_FRAMES) { frames++; previews.set(p.id, preview); }
  }
  const entries = chosen.map(p => {
    const item = items[p.itemId], content = item.content;
    const available = !['building', 'reserved'].includes(item.build?.state);
    const mode = p.presentation?.mode === 'panel' ? 'panel' : p.presentation?.mode === 'icon' ? 'icon' : 'card';
    const preview = previews.get(p.id) || null;
    return {id:p.id, itemId:item.id, title:item.title, x:p.x - left, y:p.y - top, width:p.width, height:p.height, z:Number.isFinite(p.z) ? p.z : 0, mode,
      type:item.childBoardId && !content ? 'board' : content?.kind || (item.preview ? 'image' : 'idea'), board:!!item.childBoardId,
      ...(item.review?.star ? {star:true} : {}), ...(available ? {} : {state:item.build.state}),
      ...(/^#[0-9a-f]{3,8}$/i.test(p.presentation?.paper || '') ? {paper:p.presentation.paper} : {}), ...(preview ? {preview} : {})};
  });
  const backgroundColor = board.background?.color ?? board.backgroundColor;
  return {layout:{width, height, regions:regions.map(r => ({...r, x:r.x - left, y:r.y - top})), tiles:entries,
    ...(isHexDrawingColor(backgroundColor) ? {backgroundColor} : {}),
    ...(placed.length > chosen.length ? {omitted:placed.length - chosen.length} : {})}};
}


// Fingerprints say which picture a client already has. Every look checks where each
// file really leads and its size and times; only its contents are remembered, so an
// unchanged file is not read again. Nothing here is stored on disk.
const PARALLEL=16,MAX_PARSE=2_000_000,MAX_PAGE_FILES=64,MAX_DEPTH=8,MAX_REMEMBERED=16_000_000,SETTLED_MS=2000;
const READABLE=/\.(?:html?|css|[cm]?js)$/i;
const contents=new Map();
let remembered=0; // characters, across all of contents
function forget(key) { const entry=contents.get(key); if(entry){remembered-=entry.weight;contents.delete(key);} }
function remember(key,stamp,facts) {
  const weight=key.length+stamp.length+facts.revision.length+facts.references.reduce((sum,value)=>sum+value.length,0);
  forget(key);
  contents.set(key,{stamp,facts,weight});remembered+=weight;
  while(remembered>MAX_REMEMBERED)forget(contents.keys().next().value);
}
const stampOf=details=>[details.dev,details.ino,details.size,details.mtimeNs,details.ctimeNs].join(':');
async function inParallel(values,action) {
  const pending=values[Symbol.iterator]();
  await Promise.all(Array.from({length:PARALLEL},async()=>{for(const value of pending)await action(value);}));
}
function once(map,key,build) { if(!map.has(key))map.set(key,build());return map.get(key); }

function localReferences(text,relative,rootId) {
  const found=new Set(),prefix=`/resources/${encodeURIComponent(rootId)}/`;
  for(const match of text.matchAll(/\b(?:src|href)\s*=\s*["']([^"']+)["']|\burl\(\s*["']?([^\s"')]+)|\b(?:from|import)\s*["']([^"']+)["']/gi)) {
    const ref=match[1]||match[2]||match[3];
    if(/^(?:[a-z][\w+.-]*:|\/\/|#)/i.test(ref))continue;
    let local;
    try { local=decodeURIComponent(ref.split(/[?#]/)[0]); } catch { continue; }
    if(local.startsWith('/')) {
      if(!local.startsWith(prefix))continue;
      local=local.slice(prefix.length);
    } else local=path.posix.join(path.posix.dirname(relative),local);
    if(local.split('/').some(segment=>segment.startsWith('.'))||local.includes('\\'))continue;
    found.add(local);
    if(found.size===MAX_PAGE_FILES)break; // a page never follows more files than this
  }
  return [...found];
}
// The caller has just checked that `actual` is an allowed file.
async function fileFacts(root,rootId,relative,actual) {
  const details=await stat(actual,{bigint:true});
  if(!details.isFile())return null;
  const key=JSON.stringify([root,rootId,relative,actual]),stamp=stampOf(details),known=contents.get(key);
  if(known?.stamp===stamp)return known.facts;
  // Fingerprint the file just checked, not wherever a link at `relative` leads by now.
  const checked=path.relative(root,actual).split(path.sep).join('/');
  const facts={revision:await treeRevision(root,checked),references:details.size<=MAX_PARSE&&READABLE.test(relative)?localReferences(await readFile(actual,'utf8'),relative,rootId):[]};
  // A file still being written can change again without its times showing it.
  const settled=Date.now()-Number(details.ctimeNs/1_000_000n)>SETTLED_MS;
  if(settled&&stampOf(await stat(actual,{bigint:true}))===stamp)remember(key,stamp,facts);else forget(key);
  return facts;
}
// `files` shares one look at each file between the pages of a single response.
async function htmlRevision(root,entry,rootId,files) {
  const visited=new Set(),parts=[];
  const look=relative=>once(files,JSON.stringify([root,rootId,relative]),async()=>{
    let actual;
    try { actual=await realpath(path.join(root,relative)); } catch(error) { if(!['ENOENT','ENOTDIR'].includes(error.code))throw error; return {revision:'missing',references:[]}; }
    if(!isInside(root,actual)||path.relative(root,actual).split(path.sep).some(segment=>segment.startsWith('.')))return null;
    return fileFacts(root,rootId,relative,actual);
  });
  async function visit(relative,depth=0) {
    if(visited.has(relative)||visited.size>=MAX_PAGE_FILES||depth>MAX_DEPTH)return;
    visited.add(relative);
    const facts=await look(relative);
    if(!facts)return;
    parts.push(relative,facts.revision);
    for(const reference of facts.references)await visit(reference,depth+1);
  }
  await visit(entry);
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}
// resourceRoots come from the metadata the covers were built from. Reading them again
// here would take the workspace lock once per picture.
export async function coverRevisions(config, covers, resourceRoots) {
  const files=new Map(),revisions=new Map();
  const revisionOf=(how,resource)=>once(revisions,JSON.stringify([how,resource]),async()=>{
    try {
      const file=await resolveResourceFromMetadata(config,resource,resourceRoots);
      if(how==='stat'){const details=await stat(file.path);return details.isFile()?`${details.size}-${Math.round(details.mtimeMs)}`:null;}
      const relative=path.relative(file.rootPath,file.path).split(path.sep).join('/');
      return how==='html'?await htmlRevision(file.rootPath,relative,resource.rootId,files):(await fileFacts(file.rootPath,resource.rootId,relative,file.path))?.revision??null;
    } catch(error) {
      if(![400,403,404].includes(error.status)&&!['ENOENT','ENOTDIR'].includes(error.code))throw error;
      return null;
    }
  });
  const all=Object.values(covers);
  await inParallel(all.flatMap(cover=>cover.tiles).filter(tile=>tile.resource),async tile=>{
    tile.revision=await revisionOf(tile.kind==='html'?'html':'file',tile.resource);
    if(!tile.revision){tile.kind='text';delete tile.resource;}
  });
  // Miniature previews reuse a collage revision when the same tile has one;
  // otherwise a light stat-based revision avoids hashing every Home image.
  await inParallel(all.flatMap(cover=>{
    const collage=new Map(cover.tiles.map(tile=>[tile.id,tile]));
    return (cover.layout?.tiles||[]).filter(tile=>tile.preview?.resource).map(tile=>[tile,collage.get(tile.id)]);
  }),async([tile,known])=>{
    const preview=tile.preview;
    if(known?.revision&&JSON.stringify(known.resource)===JSON.stringify(preview.resource)){preview.revision=known.revision;return;}
    if(known&&!known.resource&&known.kind==='text'){delete tile.preview;return;}
    preview.revision=await revisionOf('stat',preview.resource);
    if(!preview.revision)delete tile.preview;
  });
  return covers;
}
