// What this browser remembers of your reading, for Home and the panel: the boards you were
// on, newest first, and the things you opened. It only reads what boards keep
// (kept-place.js) and the opened list; nothing leaves the browser.
import {readPlace, middleOf, nearest, newSince} from './kept-place.js';
import {decorationBounds} from './whiteboard-geometry.js';

const KEEP = 200; // Boards a browser remembers a place for.
const store = () => { try { return localStorage; } catch { return null; } };
const live = record => record && !record.removedAt && !record.deletedAt && !record.archivedAt;
/** The item behind an opened thing's key, `items/PLACEMENT_ID`. */
export function itemOf(board, key) {
  const id = String(key).replace(/^items\//, ''), placement = (board.placements || []).find(p => p.id === id);
  return placement ? live(placement) ? board.items?.[placement.itemId] : null : board.items?.[id];
}

/** Things opened here, newest first: {board, key, at}. Anything that is not one is left out. */
export function openedList(workspaceId, storage = store()) {
  let list = null;
  try { list = JSON.parse(storage.getItem(`tinka/${workspaceId}/recent-tinkas`)); } catch {}
  return (Array.isArray(list) ? list : []).filter(entry => entry && typeof entry.board === 'string' && typeof entry.key === 'string' && Number.isFinite(entry.at)).sort((a, b) => b.at - a.at);
}
/** Boards really read here, newest first: {id, at, note}. A board you opened something on before
 *  places were kept has no note. */
export function readList(workspaceId, storage = store()) {
  const before = `tinka/${workspaceId}/`, found = new Map(), notes = [];
  try {
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (!key.startsWith(before) || !key.endsWith('/place')) continue;
      const note = readPlace(storage, key), id = key.slice(before.length, -'/place'.length);
      if (note) notes.push({id, key, note});
    }
    notes.sort((a, b) => b.note.at - a.note.at);
    for (const old of notes.splice(KEEP)) storage.removeItem(old.key);
  } catch {}
  for (const {id, note} of notes) if (note.read) found.set(id, {id, at:note.read, note});
  for (const {board:id, at} of openedList(workspaceId, storage)) if (!found.has(id) && !notes.some(entry => entry.id === id)) found.set(id, {id, at, note:null});
  return [...found.values()].sort((a, b) => b.at - a.at);
}

/** Every box on a board, in board units: {id, x, y, width, height, drawn}. */
export function thingsOf(board) {
  return [...(board.placements || []).filter(p => live(p) && live(board.items?.[p.itemId])).map(({id, x, y, width, height}) => ({id, x, y, width, height})),
    ...(board.decorations || []).map(d => ({...decorationBounds(d, board), id:d.id, drawn:true}))].filter(box => box.width > 0 && box.height >= 0);
}
const firstLine = text => String(text || '').split(/\r?\n/).map(line => line.replace(/^\s*(#{1,6}|[-*]( \[[ xX]\])?|\d+\.) /, '').replace(/[*`_~]{1,3}/g, '').trim()).find(Boolean) || '';
/** The name of where you were: what was open, else the nearest thing that has a name. Long text is no name. */
export function placeName(board, note) {
  const open = note?.open && itemOf(board, note.open.key);
  if (open) return open.title;
  const middle = middleOf(note, thingsOf(board));
  if (!middle || note.rest) return '';
  const names = new Map((board.placements || []).map(p => [p.id, board.items?.[p.itemId]?.title]));
  for (const d of board.decorations || []) { const words = d.type === 'line' || d.sticker ? '' : firstLine(d.text); if (words && words.length <= 48) names.set(d.id, words); }
  const at = nearest(thingsOf(board).filter(box => names.get(box.id)), middle.x, middle.y, {width:(note.w || 1440) / note.zoom, height:(note.h || 850) / note.zoom});
  return at ? names.get(at.id) : '';
}

/** The small picture for a thing, in the shape the panel's rows take. */
export function previewOf(item) {
  const {content, preview} = item || {}, revision = item?.updatedAt || '';
  if (preview?.resource) return {kind:'image', resource:preview.resource, revision};
  if (content?.kind === 'image') return {kind:'image', resource:content.resource, url:content.url, revision};
  if (content?.kind === 'html' && content.resource) return {kind:'html', resource:content.resource, itemId:item.id, revision};
  return content?.text || preview?.text ? {kind:'text', text:content?.text || preview.text} : null;
}
/** The thing a board is remembered by: what was open or opened last there, else the nearest one. */
function thingAt(board, note, opened) {
  if (opened[0]) return opened[0].item;
  const middle = middleOf(note, thingsOf(board)), near = middle && nearest(thingsOf(board).filter(box => !box.drawn), middle.x, middle.y, {width:Infinity, height:Infinity});
  return near ? itemOf(board, near.id) : null;
}

/** Read boards by id, several at a time. A board that is gone, put away or unreadable is null. */
export async function readBoards(client, ids) {
  return new Map(await Promise.all([...new Set(ids)].map(async id => {
    try { const board = await client.get(`/api/boards/${encodeURIComponent(id)}?changes=0`), owner = board.items?.[board.ownerItemId]; return [id, owner?.archivedAt || owner?.deletedAt ? null : board]; }
    catch { return [id, null]; }
  })));
}
/** The last boards you were on, with what to say about each. The time, the name and what is new all
 *  belong to the last real reading; a glance after it moves the picture alone.
 *  {id, at, note, board, title, place, fresh, opened, preview}. One that no longer exists is passed over. */
export async function whereYouWere(client, workspaceId, {skip = null, count = 3} = {}) {
  const list = readList(workspaceId).filter(entry => entry.id !== skip), found = [], opened = openedList(workspaceId);
  while (found.length < count && list.length) {
    const next = list.splice(0, count - found.length), boards = await readBoards(client, next.map(entry => entry.id));
    for (const entry of next) {
      const board = boards.get(entry.id);
      if (!board) continue;
      const things = opened.filter(thing => thing.board === entry.id).map(thing => ({...thing, item:itemOf(board, thing.key)})).filter(thing => live(thing.item));
      found.push({...entry, board, title:board.title, place:entry.note && entry.note.at <= entry.at ? placeName(board, entry.note) : '', fresh:entry.note ? newSince(board, entry.at) : [], opened:things, preview:previewOf(thingAt(board, entry.note, things))});
    }
  }
  return found;
}
/** Everything you opened, newest first, with its name and board; what is gone is left out. */
export async function everythingOpened(client, workspaceId) {
  const list = openedList(workspaceId), boards = await readBoards(client, list.map(entry => entry.board));
  return list.map(entry => ({...entry, from:boards.get(entry.board), item:boards.get(entry.board) && itemOf(boards.get(entry.board), entry.key)})).filter(entry => live(entry.item));
}
/** The address that opens a thing on its board. */
export const openedURL = entry => `/boards/${encodeURIComponent(entry.board)}/#${entry.key}`;
