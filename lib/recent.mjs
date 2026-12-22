// The list view behind the Navigator: what changed last, what is here, and search.
// One row per board or Tinka, each with its place, its date and a light preview.
// Derived on every read from the discovery index and file times; stores nothing.
import {createHash} from 'node:crypto';
import {assertId,storeError} from './store.mjs';
import {discoveryCatalog} from './discovery.mjs';
import {fileDates} from './file-changes.mjs';
import {RUN_MS,publicDate,time,workspaceDates} from './changes.mjs';

const SAME_MS=2000,RUN_ROWS=8,RUN_PLACEMENTS=200;
const iso=at=>new Date(at).toISOString();
const byName=new Intl.Collator('en',{numeric:true,sensitivity:'base'});
const excerpt=(value,max=240)=>value.length>max?`${value.slice(0,max-1)}…`:value;

// Dates for the board, Home and graph responses.
export async function changeDates(config,catalog){
  const {metadata,index}=catalog,files=await fileDates(config,metadata.resourceRoots,index);
  return {...workspaceDates(index,files.dates),revisions:files.revisions};
}
export async function boardChanges(config,id){
  const catalog=await discoveryCatalog(config),board=catalog?.index.boards[id];
  if(!board)return null;
  const dates=await changeDates(config,catalog),result={items:{},boards:{[id]:publicDate(dates.boards.get(id))}};
  for(const p of board.placements){
    const child=catalog.index.items[p.itemId]?.childBoardId;
    if(child&&dates.boards.has(child))result.boards[child]=publicDate(dates.boards.get(child));
    else if(dates.items.has(p.itemId))result.items[p.itemId]=publicDate(dates.items.get(p.itemId));
  }
  return result;
}

// --- Words. Every word must appear, in any order. Punctuation inside a word is part
// of it (0.6.1, C++), and a sign between short words joins them (A / B).
const fold=value=>String(value||'').normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().replace(/[‘’]/g,"'").replace(/[-_‐-―]/g,' ').replace(/\s+/g,' ').trim();
const wordy=/[\p{L}\p{N}]/u;
export function searchTerms(query){
  const tokens=fold(query).split(' ').filter(Boolean).map(token=>wordy.test(token)?token.replace(/^["'“”(\[{,.;:!?]+(?=.*[\p{L}\p{N}])|["'“”)\]},.;:!?]+$/gu,''):token);
  const terms=[];
  for(let i=0;i<tokens.length;i++){
    if(wordy.test(tokens[i])){terms.push(tokens[i]);continue;}
    const before=i&&terms.at(-1),after=tokens[i+1];
    if(before&&after&&wordy.test(after)&&(before.length<=2||after.length<=2)){terms[terms.length-1]=`${before} ${tokens[i]} ${after}`;i++;}
  }
  if(!terms.length&&tokens.length)terms.push(tokens.join(' '));
  return [...new Set(terms)];
}
// One or two characters appear inside almost every word, so they must begin one.
function find(text,term){
  for(let at=text.indexOf(term);at!==-1;at=text.indexOf(term,at+1))
    if(term.length>2||!wordy.test(term[0])||at===0||!wordy.test(text[at-1]))return at;
  return -1;
}
const has=(text,term)=>find(text,term)!==-1;
function around(value,terms){
  const line=String(value).split('\n').find(line=>terms.some(term=>has(fold(line),term)))??String(value);
  const hits=terms.map(term=>find(fold(line),term)).filter(at=>at>=0),at=hits.length?Math.min(...hits):0;
  return at>80?`…${excerpt(line.slice(at-60),200)}`:excerpt(line,200);
}
// A place narrows a search but never matches alone. Names come before the rest.
function matchRow(row,terms){
  const texts=row.words??={title:fold(`${row.title}\n${row.cardTitle||''}`),place:fold(row.trail.map(board=>board.title).join('\n')),description:fold(row.description),drawn:row.drawn.map(entry=>({entry,text:fold(entry.text)}))};
  const named=terms.filter(term=>has(texts.title,term)),rest=terms.filter(term=>!named.includes(term)&&!has(texts.place,term));
  if(!rest.length&&named.length)return {name:true,in:'title'};
  // Words the title and place do not explain, or the whole search when it is only a place.
  const wanted=rest.length?rest:terms,described=wanted.filter(term=>has(texts.description,term));
  const left=wanted.filter(term=>!described.includes(term));
  if(rest.length&&left.some(term=>!texts.drawn.some(({text})=>has(text,term))))return null;
  if(described.length)return {name:false,in:'description',text:around(row.description,described)};
  const hit=texts.drawn.map(({entry,text})=>({entry,hits:wanted.filter(term=>has(text,term)).length})).sort((a,b)=>b.hits-a.hits)[0];
  return hit?.hits?{name:false,in:'drawn',text:around(hit.entry.text,wanted),decorationId:hit.entry.id}:null;
}

// --- Places. What can be reached: Home's boards, boards that sit nowhere, and what is
// on them. Archived and deleted things, and anything only reachable through them, are not.
function places(metadata,index){
  const placed=new Set(Object.values(index.boards).flatMap(board=>board.placements.map(p=>p.itemId)));
  const trails=new Map(),spots=new Map(),usable=id=>{const item=index.items[id];return item&&!item.deleted&&!item.archived;};
  const roots=[...metadata.homeBoardIds,...Object.keys(index.boards).filter(id=>!placed.has(index.boards[id].ownerItemId))].filter(id=>usable(index.boards[id]?.ownerItemId));
  const pending=[...new Set(roots)];for(const id of pending)trails.set(id,[]);
  for(let next=0;next<pending.length;next++){
    const id=pending[next],board=index.boards[id],trail=[...trails.get(id),{id,title:board.title}];
    for(const p of board.placements){
      const item=index.items[p.itemId];if(p.archived||!usable(p.itemId))continue;
      if(!spots.has(item.id))spots.set(item.id,[]);
      spots.get(item.id).push({boardId:id,placementId:p.id,trail});
      if(item.childBoardId&&index.boards[item.childBoardId]&&!trails.has(item.childBoardId)){trails.set(item.childBoardId,trail);pending.push(item.childBoardId);}
    }
  }
  return {trails,spots};
}

// A picture the browser can show without Tinka reading any file's contents.
function itemPreview(item,revisions){
  const content=item.content,available=!['building','reserved'].includes(item.state);
  const image=item.preview?.resource||(content?.kind==='image'&&!content.url?content.resource:null);
  const resource=available&&(image||(['html','pdf'].includes(content?.kind)&&!content.url?content.resource:null));
  if(resource)return {kind:image?'image':content.kind,resource,revision:revisions.get(`${resource.rootId} ${resource.path}`)??null};
  if(available&&/^https?:\/\//i.test(item.preview?.url||''))return {kind:'image',url:item.preview.url};
  return {kind:'text',text:excerpt(String(item.preview?.text||content?.text||item.title))};
}
function boardPreview(board,index,revisions){
  const owner=index.items[board.ownerItemId];
  if(owner?.preview?.resource||owner?.preview?.url)return itemPreview(owner,revisions);
  const byId=new Map(board.placements.map(p=>[p.id,p])),tiles=[];
  for(const id of new Set([...board.reviewOrder,...byId.keys()])){
    const p=byId.get(id),item=p&&!p.archived&&index.items[p.itemId];
    if(item&&!item.deleted&&!item.archived)tiles.push({placementId:p.id,itemId:item.id,...(item.childBoardId?{kind:'board',text:excerpt(item.title)}:itemPreview(item,revisions))});
    if(tiles.length===4)break;
  }
  return {kind:'board',tiles};
}

// --- Runs. A board's newest changes, no more than 30 minutes apart, are one entry.
function newestRun(board,index,dates){
  const own=dates.own.get(board.id),created=time(board.createdAt),events=[];
  // A new nested board is its own entry. Its parent's "added" says the same thing twice.
  const child=own.what.length===1&&own.what[0]==='added'&&board.placements.some(p=>{const id=index.items[p.itemId]?.childBoardId;return id&&index.boards[id]&&Math.abs(time(index.boards[id].createdAt)-own.at)<=SAME_MS;});
  if(!child)events.push({at:own.at,own});
  if(created&&(child||created<=own.at+SAME_MS))events.push({at:created,created:true});
  const seen=new Set();
  for(const p of board.placements){
    const item=index.items[p.itemId];if(!item||item.deleted||item.archived||p.archived||item.childBoardId||seen.has(item.id))continue;
    seen.add(item.id);events.push({at:dates.items.get(item.id).at,date:dates.items.get(item.id),item,placementId:p.id});
  }
  events.sort((a,b)=>b.at-a.at);
  let end=1;while(end<events.length&&events[end-1].at-events[end].at<=RUN_MS)end++;
  const run=events.slice(0,end),members=run.filter(event=>event.item),newest=run.filter(event=>events[0].at-event.at<=SAME_MS);
  const basis=newest.map(event=>event.own?.basis||event.date?.basis||'recorded');
  const added=members.filter(event=>event.date.what.includes('added')).length;
  return {at:run[0].at,from:run.at(-1).at,basis:basis.includes('recorded')?'recorded':basis.includes('file')?'file':'atMost',
    what:run.find(event=>event.own)?.own.what||[],boardAdded:run.some(event=>event.created),added,edited:members.length-added,members};
}

const LIST_OPTIONS=new Set(['view','query','kind','boardId','group','sort','direction','changedAfter','limit','cursor']);
function parseList(input){
  if(Object.keys(input).some(key=>!LIST_OPTIONS.has(key)))throw storeError(400,'Unknown list view option.');
  const query={query:'',kind:'all',limit:25,...input};
  query.sort??='changedAt';query.direction??=query.sort==='title'?'asc':'desc';
  if(typeof query.query!=='string'||query.query.length>2000||!['all','items','boards','here'].includes(query.kind)||!['changedAt','title'].includes(query.sort)||!['asc','desc'].includes(query.direction)||!Number.isInteger(query.limit)||query.limit<1||query.limit>100||query.group!==undefined&&query.group!=='board')throw storeError(400,'Invalid list view query.');
  if(query.boardId!==undefined)assertId(query.boardId);
  if(query.kind==='here'&&query.boardId===undefined)throw storeError(400,'Give boardId for what is on this board.');
  if(query.group&&(query.query.trim()||query.kind!=='all'))throw storeError(400,'A list grouped by board has no search or kind.');
  if(query.changedAfter!==undefined&&(typeof query.changedAfter!=='string'||!Number.isFinite(Date.parse(query.changedAfter))))throw storeError(400,'Date bounds must be ISO dates.');
  if(query.cursor!==undefined&&(typeof query.cursor!=='string'||query.cursor.length>2048))throw storeError(400,'Invalid discovery cursor.');
  return query;
}
export async function listWorkspace(config,input={}){
  const query=parseList(input),catalog=await discoveryCatalog(config);
  if(!catalog)return {enabled:false,view:'list',revision:0,results:[],nextCursor:null};
  const {metadata,index}=catalog;
  if(query.boardId!==undefined&&!index.boards[query.boardId])throw storeError(404,'Board not found.');
  const identity=createHash('sha256').update(JSON.stringify({...query,cursor:undefined})).digest('hex');let offset=0;
  if(query.cursor){
    let cursor;try{cursor=JSON.parse(Buffer.from(query.cursor,'base64url').toString());}catch{throw storeError(400,'Invalid discovery cursor.');}
    if(cursor?.workspaceId!==metadata.id||cursor.revision!==metadata.revision||cursor.query!==identity)throw storeError(409,'Discovery cursor is stale or belongs to another query.');
    if(!Number.isInteger(cursor.offset)||cursor.offset<0)throw storeError(400,'Invalid discovery cursor.');offset=cursor.offset;
  }
  const dates=await changeDates(config,catalog),{trails,spots}=places(metadata,index);
  const after=query.changedAfter===undefined?-Infinity:Date.parse(query.changedAfter),turn=query.direction==='asc'?1:-1;
  const order=(a,b)=>turn*(query.sort==='title'?byName.compare(a.title,b.title):a.at-b.at)||(a.id<b.id?-1:a.id>b.id?1:0);
  const boardFacts=board=>{
    const owner=index.items[board.ownerItemId],trail=trails.get(board.id);
    return {title:board.title,...(owner.title!==board.title?{cardTitle:owner.title}:{}),trail};
  };
  const page=rows=>{const next=offset+query.limit;return {total:rows.length,rows:rows.slice(offset,next),nextCursor:next<rows.length?Buffer.from(JSON.stringify({workspaceId:metadata.id,revision:metadata.revision,query:identity,offset:next})).toString('base64url'):null};};
  const head={enabled:true,view:'list',workspaceId:metadata.id,revision:metadata.revision};

  if(query.group){
    const entries=[...trails.keys()].map(id=>({id,title:index.boards[id].title,run:newestRun(index.boards[id],index,dates)})).map(entry=>({...entry,at:entry.run.at})).filter(entry=>entry.at>=after).sort(order);
    const {total,rows,nextCursor}=page(entries);
    return {...head,group:'board',total,entries:rows.map(({id,run})=>({board:{id,...boardFacts(index.boards[id]),drawnCount:index.boards[id].drawnCount},changed:{at:iso(run.at),what:run.what,basis:run.basis},from:iso(run.from),boardAdded:run.boardAdded,
      counts:{added:run.added,edited:run.edited},total:run.members.length,placementIds:run.members.slice(0,RUN_PLACEMENTS).map(member=>member.placementId),
      rows:run.members.slice(0,RUN_ROWS).map(({item,date,placementId})=>({id:item.id,title:item.title,kind:item.kind,placementId,changed:publicDate(date),preview:itemPreview(item,dates.revisions)})),
      ...(run.members.length?{}:{preview:boardPreview(index.boards[id],index,dates.revisions)})})),nextCursor};
  }

  const all=[];
  const spotOf=id=>{const list=spots.get(id)||[],here=list.find(spot=>spot.boardId===query.boardId);return {list,here,spot:here||list[0]};};
  for(const id of trails.keys()){
    const board=index.boards[id],found=spotOf(board.ownerItemId),date=dates.boards.get(id);
    if(!trails.get(id).length&&!found.here)found.spot=null; // On Home itself, whatever else it sits on.
    all.push({type:'board',id,at:date.at,date,description:board.description||index.items[board.ownerItemId].description,drawn:board.drawn||[],...boardFacts(board),...found,...(found.here?{trail:found.here.trail}:{}),source:board});
  }
  for(const [id,list] of spots){
    const item=index.items[id];if(item.childBoardId&&trails.has(item.childBoardId))continue;
    const found=spotOf(id),date=dates.items.get(id);
    if(list.length)all.push({type:'item',id,at:date.at,date,title:item.title,description:item.description,drawn:[],...found,trail:found.spot.trail,source:item});
  }
  const terms=searchTerms(query.query),matched=[];
  for(const row of all){
    if(row.at<after)continue;
    if(query.query.trim()){row.match=terms.length?matchRow(row,terms):null;if(!row.match)continue;}
    matched.push(row);
  }
  const kinds={all:()=>true,boards:row=>row.type==='board',items:row=>row.type==='item',here:row=>!!row.here};
  const count=kind=>matched.filter(kinds[kind]).length;
  const chosen=matched.filter(kinds[query.kind]).sort((a,b)=>(b.match?.name?1:0)-(a.match?.name?1:0)||order(a,b));
  const {total,rows,nextCursor}=page(chosen);
  return {...head,total,counts:{all:matched.length,boards:count('boards'),items:count('items'),...(query.boardId!==undefined?{here:count('here')}:{})},
    ...(terms.length?{terms,...(!matched.length&&terms.length>1?{words:terms.filter(word=>word.length>2).map(word=>({word,count:all.filter(row=>row.at>=after&&matchRow(row,[word])).length}))}:{})}:{}),
    results:rows.map(row=>{
      const board=row.type==='board',owner=board?index.items[row.source.ownerItemId]:row.source;
      return {type:row.type,id:row.id,title:row.title,...(row.cardTitle?{cardTitle:row.cardTitle}:{}),description:excerpt(row.description),kind:board?'board':row.source.kind,...(board?{ownerItemId:owner.id,itemCount:row.source.placements.filter(p=>!p.archived&&!index.items[p.itemId]?.deleted&&!index.items[p.itemId]?.archived).length,drawnCount:row.source.drawnCount}:{}),
        createdAt:row.source.createdAt,changed:publicDate(row.date),star:owner.star,
        place:row.spot?{boardId:row.spot.boardId,placementId:row.spot.placementId}:null,trail:row.trail,placeCount:row.list.length,here:!!row.here,
        preview:board?boardPreview(row.source,index,dates.revisions):itemPreview(row.source,dates.revisions),...(row.match?{match:row.match}:{}),
        url:board?`/boards/${encodeURIComponent(row.id)}/`:`/app/item.html?item=${encodeURIComponent(row.id)}`};
    }),nextCursor};
}
