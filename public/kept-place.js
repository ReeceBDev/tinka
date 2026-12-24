// Where a person was on a board, kept so the board opens there again. One small note
// per board, in this browser only (`tinka/WORKSPACE/BOARD/place`); nothing is written
// to the project. Everything here is a pure function of the note and the board.
//   at      when this browser was last used on the board
//   read    when the board was last really read here; absent for a glance
//   zoom    how close; x, y the board point in the middle of the window (board units,
//           never screen numbers: those shift when a board grows to the left or up)
//   near    the thing the middle was on or beside, {id, dx, dy} from its top left corner
//   rest    the view was the board's own start, in a window of w by h
//   grid    {id, dy, top} the first card in Grid's window
//   open    {key, revision} the Tinka that was open
const number = value => typeof value === 'number' && Number.isFinite(value);
const word = value => typeof value === 'string' && value.length > 0 && value.length < 600;
const DAY = 24 * 60 * 60e3;
export const READ_MS = 10e3;
const STEP_MS = 2e3;

export const placeKey = (workspaceId, boardId) => `tinka/${workspaceId}/${boardId}/place`;

/** A note as it was saved, or null for anything that is not one. A damaged part is left out. */
export function parsePlace(text) {
  let saved = null;
  try { saved = JSON.parse(text || 'null'); } catch {}
  if (!saved || typeof saved !== 'object' || !number(saved.at)) return null;
  const note = {at:saved.at};
  if (number(saved.read)) note.read = saved.read;
  if (number(saved.zoom) && saved.zoom > 0 && number(saved.x) && number(saved.y)) {
    Object.assign(note, {zoom:saved.zoom, x:saved.x, y:saved.y});
    if (number(saved.w) && number(saved.h)) Object.assign(note, {w:saved.w, h:saved.h, ...(saved.rest === true ? {rest:true} : {})});
    if (word(saved.near?.id) && number(saved.near.dx) && number(saved.near.dy)) note.near = {id:saved.near.id, dx:saved.near.dx, dy:saved.near.dy};
  }
  if (number(saved.grid?.top)) note.grid = {top:saved.grid.top, ...(word(saved.grid.id) && number(saved.grid.dy) ? {id:saved.grid.id, dy:saved.grid.dy} : {})};
  if (word(saved.open?.key)) note.open = {key:saved.open.key, ...(word(saved.open.revision) ? {revision:saved.open.revision} : {})};
  return note;
}
export function readPlace(storage, key) { try { return parsePlace(storage.getItem(key)); } catch { return null; } }
export function writePlace(storage, key, note) { try { storage.setItem(key, JSON.stringify(note)); } catch {} }

// How far a point is from a box; 0 inside it.
const away = (box, x, y) => Math.hypot(Math.max(box.x - x, 0, x - box.x - box.width), Math.max(box.y - y, 0, y - box.y - box.height));
/** The thing a point is on or beside. things: {id, x, y, width, height, drawn}. An area larger
 *  than the window says little about where you are, so it is taken only when nothing else is near. */
export function nearest(things, x, y, window) {
  let best = null, far = Infinity, area = Infinity;
  const reach = Math.hypot(window.width, window.height);
  for (const box of things) {
    const size = box.width * box.height;
    const d = away(box, x, y) + (box.drawn && size > window.width * window.height ? reach : 0);
    if (d < far || d === far && size < area) { best = box; far = d; area = size; }
  }
  return best && {id:best.id, dx:x - best.x, dy:y - best.y};
}
/** What to keep for a canvas view: view {x, y, zoom} moves the plane, origin is where board 0,0 is drawn. */
export function placeOf({view, origin, size, things, rest = false}) {
  const x = (size.width / 2 - view.x) / view.zoom - origin.x, y = (size.height / 2 - view.y) / view.zoom - origin.y;
  const near = nearest(things, x, y, {width:size.width / view.zoom, height:size.height / view.zoom});
  const tenth = value => Math.round(value * 10) / 10;
  return {zoom:view.zoom, x:tenth(x), y:tenth(y), w:size.width, h:size.height, ...(rest ? {rest:true} : {}), ...(near ? {near:{id:near.id, dx:tenth(near.dx), dy:tenth(near.dy)}} : {})};
}
/** The board point a note's window was centred on. It goes along with the thing it was beside. */
export function middleOf(note, things) {
  if (!note || !number(note.zoom)) return null;
  const thing = note.near && things.find(box => box.id === note.near.id);
  return thing ? {x:thing.x + note.near.dx, y:thing.y + note.near.dy} : {x:note.x, y:note.y};
}
/** The view that shows a kept place, or null when the board should open at its start: the note has no
 *  place, it was at the start in another window size, or nothing is left to see there. */
export function viewOf(note, {origin, size, things}) {
  const middle = middleOf(note, things);
  if (!middle || note.rest && (note.w !== size.width || note.h !== size.height)) return null;
  const {x, y} = middle, width = size.width / note.zoom, height = size.height / note.zoom;
  if (things.length && !things.some(box => box.x < x + width / 2 && box.x + box.width > x - width / 2 && box.y < y + height / 2 && box.y + box.height > y - height / 2)) return null;
  return {zoom:note.zoom, x:size.width / 2 - (x + origin.x) * note.zoom, y:size.height / 2 - (y + origin.y) * note.zoom};
}
/** What was added to a board since: one placement for each new Tinka or board, newest first.
 *  Changed ones are not new, and drawn things carry no date. Your own never count, because
 *  using a board, and every save made on it here, moves `at`. */
export function newSince(board, at) {
  const seen = new Set(), found = [];
  if (!number(at)) return found;
  for (const p of board?.placements || []) {
    const item = board.items?.[p.itemId], made = Date.parse(item?.createdAt);
    if (!(made > at) || p.removedAt || p.deletedAt || p.archivedAt || item.deletedAt || item.archivedAt || item.id === board.ownerItemId || seen.has(p.itemId)) continue;
    seen.add(p.itemId); found.push({id:p.id, made});
  }
  return found.sort((a, b) => b.made - a.made).map(entry => entry.id);
}
/** Whether coming back needs a word: something is new, or it has been more than a day. */
export const worthSaying = (note, fresh, now) => fresh > 0 || now - note.at > DAY;

/** Reading is ten seconds of moving about, or doing something. A pause counts for two seconds at most,
 *  so a page left open is not being read. */
export class Reading {
  constructor() { this.spent = 0; this.last = null; }
  used(now) { if (this.last !== null) this.spent += Math.max(0, Math.min(STEP_MS, now - this.last)); this.last = now; }
  did() { this.spent = READ_MS; }
  get real() { return this.spent >= READ_MS; }
}
