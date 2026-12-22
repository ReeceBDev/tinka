// When did this last change? The content decides whether something changed; the clock
// only says when. Moving, resizing, grouping, restyling, starring, voting, commenting,
// archiving and viewing are not changes. `updatedAt` keeps its own meaning (the last
// write of any kind); this module never sets it.
//
// Stored, optional, on an item or a board, written only by commitStore (lib/store.mjs):
//   changed: {at, what:[...], sum, atMost?, wrote?, copied?}
//     at      when its own content last changed
//     what    what happened in that run, newest kind first (see describe)
//     sum     rule number and fingerprint of the content parts plus the document ID
//     atMost  the date is "no later than": it was written before changes were told
//             apart from moves and stars, or the document came from a migration
//     wrote   Tinka's last write, when that write left updatedAt alone
//     copied  disk time of a clone, copy or pull that a later write replaced
import {createHash} from 'node:crypto';

export const RUN_MS=30*60e3;        // Changes on one board this close together are one run.
export const COPY_MS=120e3;         // Tinka's own writes land within milliseconds of their stamp.
const TOUCH_MS=2000;                // Stamps of one creation can differ by a few milliseconds.
const PROOF_MS=60e3;                // A board stamp this close to a proven change is that change.
const RULE='1';
// Milliseconds, or 0 for anything that is not a real date.
export const time=value=>typeof value==='number'?Math.abs(value)<=8.64e15?value:0:Date.parse(value)||0;
const iso=value=>new Date(value).toISOString();
const gone=placement=>placement.removedAt||placement.deletedAt;
const words=entry=>String(entry.text||'').trim();
// An empty Text block, or a container without a label, is not content yet.
const drawn=entry=>!(entry.type==='text'||entry.container)||words(entry)!=='';
// Hand-edited metadata can hold anything; a list that is not one counts as empty.
const list=value=>Array.isArray(value)?value.filter(Boolean):[];
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);

function parts(collection,value){
  if(collection==='items'){
    const {openMode,startInstructions,...content}=value.content||{};
    return {title:value.title,description:value.description||'',content,preview:value.preview||null,resources:list(value.resources),revisions:list(value.revisions)};
  }
  return {title:value.title,description:value.description||'',
    tinkas:list(value.placements).filter(p=>!gone(p)).map(p=>p.itemId).sort(),
    drawings:list(value.decorations).filter(drawn).map(d=>[d.id,d.type,words(d)]).sort((a,b)=>a[0]<b[0]?-1:1)};
}
export const contentSum=(collection,value)=>`${RULE}:${createHash('sha256').update(JSON.stringify([value.id,parts(collection,value)])).digest('hex').slice(0,16)}`;

// The recorded change, or null when there is none or the content has since been
// written by something that did not record it (an older app, a hand edit).
export function recordedChange(collection,value){
  const saved=value.changed;
  if(!saved||typeof saved!=='object'||!time(saved.at)||typeof saved.sum!=='string')return null;
  // A later rule's fingerprint cannot be checked here, so its date is trusted.
  if(saved.sum.startsWith(`${RULE}:`)&&saved.sum!==contentSum(collection,value))return null;
  return {at:time(saved.at),what:Array.isArray(saved.what)?saved.what.filter(kind=>typeof kind==='string').slice(0,8):[],atMost:saved.atMost===true};
}
// A date for content written before changes were recorded. updatedAt may have been a
// star, an archive or a move, so it is certain only where it matches a creation.
export function unrecordedItem(item){
  const at=time(item.updatedAt)||time(item.createdAt),created=!item.legacy&&time(item.updatedAt)&&Math.abs(at-time(item.createdAt))<=TOUCH_MS;
  return {at,what:created?['added']:[],atMost:!created};
}
// `proof` is the newest change known to have happened on the board itself.
export function unrecordedBoard(board,proof){
  const at=time(board.updatedAt)||time(board.createdAt),proven=!!time(board.updatedAt)&&!board.legacy&&at-Math.max(time(board.createdAt),proof)<=PROOF_MS;
  const created=proven&&at-time(board.createdAt)<=TOUCH_MS;
  return {at,what:created?['created']:[],atMost:!proven};
}
export function boardProof(board,items){
  let proof=0;
  // A creation date can be supplied by the caller. One after the board's own last
  // write says nothing about the board.
  const latest=time(board.updatedAt)+TOUCH_MS,seen=at=>{if(at<=latest&&at>proof)proof=at;};
  for(const p of list(board.placements)){
    seen(time(p.removedAt));seen(time(p.deletedAt));
    if(!gone(p)&&items?.[p.itemId])seen(time(items[p.itemId].createdAt));
  }
  return proof;
}
function dateBefore(collection,value,items){
  return recordedChange(collection,value)||(collection==='items'?unrecordedItem(value):unrecordedBoard(value,boardProof(value,items)));
}

function describe(collection,before,after){
  const a=parts(collection,before),b=parts(collection,after),what=[];
  if(collection==='boards'&&!same(a.tinkas,b.tinkas)){
    const left=new Map();for(const id of a.tinkas)left.set(id,(left.get(id)||0)+1);
    let added=false;for(const id of b.tinkas)left.get(id)?left.set(id,left.get(id)-1):added=true;
    if(added)what.push('added');
    if([...left.values()].some(Boolean))what.push('removed');
  }
  if(collection==='boards'&&!same(a.drawings,b.drawings))what.push('drawings');
  if(a.title!==b.title)what.push('renamed');
  if(['description','content','preview','resources','revisions'].some(key=>!same(a[key],b[key])))what.push('edited');
  return what;
}
// The one rule every write passes through. Returns the `changed` value for a document
// about to be written; any value supplied by the caller has already been ignored.
// `diskTime` is the replaced file's own time, when there was one.
export function stampChange(collection,before,after,{at,items,diskTime,estimated}={}){
  const sum=contentSum(collection,after);
  if(!before)return {at,what:[collection==='boards'?'created':'added'],sum,...(estimated?{atMost:true}:{})};
  const prior=dateBefore(collection,before,items),what=describe(collection,before,after);
  const next=what.length
    ?{at,what:[...new Set([...what,...(time(at)-prior.at<=RUN_MS?prior.what:[])])].slice(0,8),sum}
    :{at:iso(prior.at),what:prior.what,sum,...(prior.atMost?{atMost:true}:{})};
  if(after.updatedAt===before.updatedAt)next.wrote=at;
  const copied=diskTime&&Math.abs(diskTime-lastWrite(before))>COPY_MS?iso(diskTime):before.changed?.copied;
  if(time(copied))next.copied=copied;
  return next;
}
// When Tinka itself last wrote this document. Its disk time matches, unless a clone,
// copy, pull or another program wrote the file. Re-anchoring by 1.18 and earlier left
// updatedAt alone but dated each moved highlight.
export function lastWrite(value){
  let at=Math.max(time(value.updatedAt),time(value.changed?.wrote));
  for(const mark of Object.values(value.review?.highlights||{}))for(const move of list(mark?.reanchored))at=Math.max(at,time(move?.at));
  return at;
}

// --- Dates for the whole workspace, derived from the discovery index on every read ---

// index rows (lib/discovery.mjs) and file dates (lib/file-changes.mjs) in, dates out.
// own: what happened directly on a board. boards: the newest change anywhere inside.
export function workspaceDates(index,fileDates=new Map()){
  const items=new Map(),own=new Map(),boards=new Map();
  for(const row of Object.values(index.items)){
    let date=row.recorded||unrecordedItem(row);
    let basis=date.atMost?'atMost':'recorded';
    const file=fileDates.get(row.id);
    if(file&&file.at>date.at+5000)date={at:file.at,what:['file',...(file.at-date.at<=RUN_MS?date.what:[])]},basis='file';
    items.set(row.id,{at:date.at,what:date.what,basis});
  }
  for(const board of Object.values(index.boards)){
    const date=board.recorded||unrecordedBoard(board,Math.max(board.goneAt||0,boardProof(board,index.items)));
    own.set(board.id,{at:date.at,what:date.what,basis:date.atMost?'atMost':'recorded'});
  }
  // Containment has no cycles in valid data; `open` keeps damaged data finite.
  const open=new Set();
  const visit=id=>{
    if(boards.has(id))return boards.get(id);
    const board=index.boards[id];let best=own.get(id);
    if(open.has(id))return best;
    open.add(id);
    const owner=index.items[board.ownerItemId],ownerDate=items.get(board.ownerItemId);
    // An old stamp on a board's card may be a star on the board; it proves nothing.
    if(ownerDate&&(owner.content||ownerDate.basis!=='atMost')&&ownerDate.at>best.at)best=ownerDate;
    for(const p of board.placements){
      const item=index.items[p.itemId];if(!item||item.deleted)continue;
      const child=item.childBoardId&&index.boards[item.childBoardId]&&visit(item.childBoardId);
      const date=child||items.get(item.id);
      if(date.at>best.at)best={at:date.at,what:date.what,basis:date.basis,
        via:date.via||(child?{type:'board',id:item.childBoardId,title:index.boards[item.childBoardId].title}:{type:'item',id:item.id,title:item.title})};
    }
    open.delete(id);boards.set(id,best);return best;
  };
  for(const id of Object.keys(index.boards))visit(id);
  return {items,own,boards};
}
export const publicDate=date=>date&&date.at?{at:iso(date.at),what:date.what,basis:date.basis,...(date.via?{via:date.via}:{})}:null;
