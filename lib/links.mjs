import {workspaceView} from './workspace.mjs';
import {discoveryCatalog} from './discovery.mjs';
import {verifiedURL,linkRecovery} from './config.mjs';

// Direct Tinka links for agents to hand the user. An item link opens that Tinka
// itself on its board (`/boards/BOARD/#items/PLACEMENT`); leaving it lands on its
// tile. A board link opens the board. They open only on this computer.
export const baseURL=config=>`http://127.0.0.1:${config.port}/`;
// `base` is a running instance's URL or a config (its saved port).
const origin=base=>typeof base==='string'?base:baseURL(base);
export const boardLink=(base,boardId)=>`${origin(base)}boards/${encodeURIComponent(boardId)}/`;
export const itemLink=(base,boardId,placementId)=>`${boardLink(base,boardId)}#items/${encodeURIComponent(placementId)}`;
// Ready to paste into a chat.
export const markdownLink=(title,url)=>`[${String(title).replace(/\s+/g,' ').replace(/[\\[\]]/g,'\\$&')}](${url})`;

// Active placements of an item on active boards, `preferBoard` first.
export async function itemPlaces(config,itemId,{preferBoard,limit=8}={}){
  const view=await workspaceView(config,'graph',{covers:false});
  if(!view.enabled)return [];
  const gone=new Set(view.items.filter(item=>item.archivedAt||item.deletedAt).map(item=>item.id));
  if(gone.has(itemId))return [];
  const places=[];
  for(const board of view.boards){
    if(gone.has(board.ownerItemId))continue;
    for(const placement of board.placements)if(placement.itemId===itemId&&!placement.archivedAt&&!placement.removedAt)places.push({boardId:board.id,boardTitle:board.title,placementId:placement.id});
  }
  places.sort((a,b)=>(b.boardId===preferBoard)-(a.boardId===preferBoard));
  return places.slice(0,limit);
}
export async function findPlacement(config,placementId){
  const view=await workspaceView(config,'graph',{covers:false});
  if(!view.enabled)return null;
  for(const board of view.boards){const placement=board.placements.find(p=>p.id===placementId&&!p.removedAt);if(placement)return {boardId:board.id,boardTitle:board.title,placementId,itemId:placement.itemId};}
  return null;
}

// A board opens as a board: its tile has nothing of its own to show full size.
const opensAsBoard=item=>!!item?.childBoardId&&!item.content;
// Links from the saved index: `item` lists every active place, preferred board first.
export async function linkFinder(config,base=config){
  const catalog=await discoveryCatalog(config);
  if(!catalog)return null;
  const {items,boards}=catalog.index,live=item=>!!item&&!item.archived&&!item.deleted;
  const board=id=>boards[id]&&live(items[boards[id].ownerItemId])?boardLink(base,id):null;
  const placement=(boardId,id)=>{
    const item=items[boards[boardId]?.placements.find(p=>p.id===id)?.itemId];
    return opensAsBoard(item)&&board(item.childBoardId)||itemLink(base,boardId,id);
  };
  const item=(id,preferBoard)=>{
    if(!live(items[id]))return [];
    if(opensAsBoard(items[id]))return [board(items[id].childBoardId)].filter(Boolean);
    return Object.values(boards).filter(row=>live(items[row.ownerItemId])).sort((a,b)=>(b.id===preferBoard)-(a.id===preferBoard))
      .flatMap(row=>row.placements.filter(p=>p.itemId===id&&!p.archived).map(p=>itemLink(base,row.id,p.id)));
  };
  return {catalog,board,item,placement};
}

const BOARD_ONLY=new Set(['createBoard','updateBoard','createDecoration','updateDecoration','removeDecoration','remove','archive','restoreMovement','updateWorkspace','groupOccurrences','ungroupOccurrences','restackOccurrences']);
const NO_LINK=new Set(['deleteItem','archiveItem']);
const MAX_LINKS=20;
// {link, links?} for a changing operation's response: one item link when one
// Tinka was added or changed, otherwise the board link plus each item's link.
// Never throws; a committed change is not reported as failed for want of a link.
export async function linksFor(config,type,input={},response={}){
  try{
    if(type==='guarded'){type=input.operation?.type;input=input.operation||{};}
    const result=response?.result||{};
    if(NO_LINK.has(type))return {};
    const boardId=result.boardId||input.boardId||input.targetBoardId;
    if(type==='createBoard'&&result.boardId)return {link:boardLink(config,result.boardId)};
    if(BOARD_ONLY.has(type))return boardId?{link:boardLink(config,boardId)}:{};
    if(result.boardId&&Array.isArray(result.placementIds)&&result.placementIds.length){
      // A new item without a board of its own needs no lookup.
      const open=type==='createItem'&&!input.item?.childBoardId?null:await linkFinder(config);
      const links=result.placementIds.slice(0,MAX_LINKS).map(id=>open?open.placement(result.boardId,id):itemLink(config,result.boardId,id));
      return links.length===1?{link:links[0]}:{link:boardLink(config,result.boardId),links};
    }
    const itemId=result.itemId||input.itemId;
    if(typeof itemId==='string'){
      const links=((await linkFinder(config))?.item(itemId,boardId)||[]).slice(0,8);
      if(links.length)return links.length===1?{link:links[0]}:{link:links[0],links};
    }
    return boardId&&typeof boardId==='string'?{link:boardLink(config,boardId)}:{};
  }catch{return {};}
}
const relative=url=>{const parsed=new URL(url);return `${parsed.pathname}${parsed.search}${parsed.hash}`;};
// Adds `link` to what a search or a read returns, so an agent never has to build one.
// The server is checked once per call; without it, rows carry `linkPath`.
const READS=new Set(['workspace.search','workspace.recent','item.get','board.get']);
export async function withReadLinks(config,name,response){
  if(!READS.has(name)||!response||typeof response!=='object')return response;
  try{
    const open=await linkFinder(config);
    if(!open)return response;
    const running=await verifiedURL(config);let any=false;
    const linked=(row,type)=>{
      const url=type==='board'?open.board(row.id):open.item(row.id,row.place?.boardId)[0];
      if(!url)return row;
      any=true;return {...row,...(running?{link:url}:{linkPath:relative(url)})};
    };
    const out=Array.isArray(response.results)?{...response,results:response.results.map(row=>linked(row,row.type))}:linked(response,name==='board.get'?'board':'item');
    return any&&!running?{...out,...linkRecovery(config)}:out;
  }catch{return response;}
}
// Adds the links beside revision and result, leaving both unchanged.
export async function withLinks(config,type,input,response){
  if(!response||typeof response!=='object'||Array.isArray(response))return response;
  try{
    const links=await linksFor(config,type,input,response);
    if(!links.link)return response;
    if(await verifiedURL(config))return {...response,...links};
    // Disk operations remain useful while stopped. Never send someone to the
    // unrelated project that may now occupy this saved address.
    return {...response,linkPath:relative(links.link),...(links.links?{linkPaths:links.links.map(relative)}:{}),...linkRecovery(config)};
  }catch{return response;}
}
