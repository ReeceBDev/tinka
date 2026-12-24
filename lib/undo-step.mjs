// Puts one recorded step of one board back, beside whatever others did since.
//
// A receipt holds every thing the step changed, as it `was` before and as the step
// `left` it. Only fields that differ between those two are the step's own. They are
// compared with what is there now and put back; everything else stays as it is.
// A field that somebody changed again refuses the whole step. Nothing is overwritten.
//
// Some values follow from other things and are nobody's words or place: where a
// container puts its children, how large it is, the stacking key, and the spot an
// attached arrow falls back to. They return exactly when untouched, and never refuse.
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as equal} from 'node:util';
import {storeError} from './store.mjs';
import {containerChildKey,containerChildren,isActiveContainerPlacement,layoutContainers,validateContainer} from './containers.mjs';
import {setOccurrenceGroups,validateOccurrenceGroups} from './occurrence-groups.mjs';
import {resolveLine} from '../public/whiteboard-geometry.js';

const own = (value,key) => Object.hasOwn(value,key);
const clone = value => structuredClone(value);
const live = placement => !placement.removedAt && !placement.deletedAt;
const keysOf = (...values) => new Set(values.flatMap(value => Object.keys(value)));
const byIndex = (a,b) => a.index - b.index;
const byId = records => new Map(records.map(record => [record.value.id,record.value]));

// A reason that starts with "It" or "Somebody" can also end the page's sentence: "was not
// undone, because it …".
export const changedSince = () => storeError(409,'It has been changed again since.');
export const wordsOnIt = what => storeError(409,`Somebody has written a ${what} on it since.`);
export const nothingLeft = () => storeError(409,'It is no longer there.');

// Take out of a list what the step added, put back what it took out, and undo its own
// reordering. Entries that others added or removed stay added or removed.
export function mergeList(current, before, after, {key = value => value, strict = false, present = () => true} = {}) {
  const [now,was,left] = [current,before,after].map(list => new Set(list.map(key)));
  const added = value => left.has(key(value)) && !was.has(key(value));
  const removed = before.filter(value => !left.has(key(value)) && present(value));
  if (strict && (after.some(value => added(value) && present(value) && !now.has(key(value))) || removed.some(value => now.has(key(value)))))
    throw changedSince();
  let next = current.filter(value => !added(value));
  const shared = value => was.has(key(value)) && left.has(key(value)) && now.has(key(value));
  const order = list => list.filter(shared).map(key);
  if (!equal(order(before),order(after))) {
    if (!equal(order(next),order(after))) throw changedSince();
    const slots = before.filter(shared);
    next = next.map(value => shared(value) ? slots.shift() : value);
  }
  for (const value of removed) {
    if (now.has(key(value))) continue;
    // Right behind the nearest earlier neighbour that is still in the list.
    let at = 0;
    for (let index = before.indexOf(value) - 1; index >= 0 && !at; index--)
      at = next.findIndex(entry => key(entry) === key(before[index])) + 1;
    next.splice(at,0,clone(value));
  }
  return next;
}

// Where an arrow end points, without the spot it falls back to.
export function attachedTo(end) {
  if (!end || typeof end !== 'object' || !own(end,'fallback')) return end;
  const {fallback,...place} = end;
  return place;
}
const attached = end => !!(end?.placementId || end?.decorationId);
const isEnd = key => key === 'from' || key === 'to';
const isPosition = key => key === 'x' || key === 'y';
const isSize = key => key === 'width' || key === 'height';

// child -> container ID, for the containers in a list of decorations.
function insideOf(decorations) {
  const inside = new Map();
  for (const entry of decorations)
    for (const child of containerChildren(entry)) inside.set(containerChildKey(child),entry.id);
  return inside;
}

// member -> group ID.
function groupedIn(groups) {
  return new Map(groups.flatMap(group => [['placement',group.placementIds],['decoration',group.decorationIds]]
    .flatMap(([kind,ids]) => (Array.isArray(ids) ? ids : []).map(id => [`${kind}:${id}`,group.id]))));
}

// A thing about to be taken off the board must be as the step left it, or somebody's
// work on it would go with it.
function requireUntouched(now, left, step, ref) {
  if (step.nowInside.get(ref) !== step.leftInside.get(ref)) throw changedSince();
  if (step.nowGrouped.has(ref) && step.nowGrouped.get(ref) !== step.leftGrouped.get(ref)) throw changedSince();
  for (const key of keysOf(now,left)) {
    if (key === 'z' || isPosition(key) && step.leftInside.has(ref) || isSize(key) && left.container) continue;
    if (!(isEnd(key) ? equal(attachedTo(now[key]),attachedTo(left[key])) : equal(now[key],left[key]))) throw changedSince();
  }
}

function putBack(now, was, left, step, ref) {
  const value = {...now}, inside = step.leftInside.get(ref), rehomed = inside !== step.wasInside.get(ref);
  // That container is gone or lost it, and somebody gave the thing a place of its own.
  if (inside && rehomed && step.nowInside.get(ref) !== inside && (now.x !== left.x || now.y !== left.y)) throw changedSince();
  const restore = key => { if (own(was,key)) value[key] = clone(was[key]); else delete value[key]; };
  for (const key of keysOf(was,left)) {
    if (equal(was[key],left[key])) continue;
    const untouched = equal(now[key],left[key]);
    if (key === 'container' && was.container && left.container && now.container) {
      const container = value.container = {...now.container};
      for (const setting of keysOf(was.container,left.container)) {
        if (setting === 'children' || equal(was.container[setting],left.container[setting])) continue;
        if (!equal(now.container[setting],left.container[setting])) throw changedSince();
        if (own(was.container,setting)) container[setting] = was.container[setting]; else delete container[setting];
      }
      // The children wait until every thing of this step is back on the board.
      if (!equal(was.container.children,left.container.children)) step.children.push([now.id,was.container.children,left.container.children]);
    } else if (isPosition(key) && step.leftInside.has(ref)) {
      // Its container placed it. A thing that entered one gets its old place back.
      if (untouched || rehomed) restore(key);
    } else if (isSize(key) && left.container) {
      if (untouched || !was.container) restore(key);
    } else if (key === 'z' && !step.stackingOnly) {
      if (untouched) restore(key);
    } else if (isEnd(key) && was[key] && left[key] && now[key]) {
      const repointed = !equal(attachedTo(was[key]),attachedTo(left[key]));
      if (untouched || repointed && equal(attachedTo(now[key]),attachedTo(left[key]))) restore(key);
      else if (repointed) throw changedSince();
    } else {
      if (!untouched) throw changedSince();
      restore(key);
    }
  }
  return equal(value,was) ? clone(was) : value;
}

function mergeThings(list, before, after, step, kind) {
  const was = byId(before), left = byId(after), current = new Map(list.map(entry => [entry.id,entry]));
  const next = new Map(), insert = [];
  const itemGone = entry => kind === 'placement' && step.items[entry.itemId]?.deletedAt;
  for (const id of new Set([...was.keys(),...left.keys()])) {
    const now = current.get(id), a = was.get(id), b = left.get(id), ref = `${kind}:${id}`;
    if (!b) {
      if (now) throw changedSince();
      if (itemGone(a)) step.missing[kind]++; else insert.push(before.find(record => record.value === a));
      continue;
    }
    // Somebody deleted it since. There is nothing to put back, and it stays deleted.
    if (!now || now.deletedAt && !b.deletedAt || now.removedAt && !b.removedAt) { step.missing[kind]++; continue; }
    if (!a || !live(a) && live(b)) { requireUntouched(now,b,step,ref); step.taken[kind].add(id); }
    next.set(id,a ? putBack(now,a,b,step,ref) : null);
  }
  // Survivors keep their place in the array, unless the step itself changed the order.
  const places = (records, other) => { let skipped = 0;
    return new Map([...records].sort(byIndex).flatMap(({index,value}) => other.has(value.id) ? [[value.id,index - skipped]] : (skipped++,[]))); };
  const from = places(before,left), to = places(after,was);
  const reordered = [...from].some(([id,index]) => to.get(id) !== index);
  if (reordered) for (const {index,value} of before) if (next.get(value.id)) { insert.push({index,value:next.get(value.id)}); next.set(value.id,null); }
  const result = list.flatMap(entry => !next.has(entry.id) ? [entry] : next.get(entry.id) ? [next.get(entry.id)] : []);
  for (const {index,value} of insert.sort(byIndex)) result.splice(Math.min(index,result.length),0,clone(value));
  return result;
}

// This version can only shrink a group (by deleting a member) or replace it by a new one.
// A newer Tinka may have given it a name or a member: that never goes unseen.
const settings = ({id,placementIds,decorationIds,...rest}) => rest;
function mergeGroups(board, before, after) {
  const was = byId(before), left = byId(after);
  const members = {placementIds:new Set(board.placements.filter(live).map(entry => entry.id)),decorationIds:new Set(board.decorations.map(entry => entry.id))};
  const fields = Object.keys(members), listed = group => fields.filter(field => Array.isArray(group[field])), size = group => listed(group).reduce((sum,field) => sum + group[field].length,0);
  // Too few members left. A plain group just ends, one with settings of its own must not.
  const keep = group => { if (size(group) >= 2) return [group]; if (Object.keys(settings(group)).length) throw changedSince(); return []; };
  const groups = (board.groups || []).flatMap(now => {
    const a = was.get(now.id), b = left.get(now.id);
    if (!b) { if (a) throw changedSince(); return [now]; }
    if (!a) {
      if (!equal(settings(now),settings(b)) || fields.some(field => (now[field] || []).some(id => !b[field]?.includes(id)))) throw changedSince();
      return [];
    }
    const group = {...now,...Object.fromEntries(listed(now).map(field => [field,mergeList(now[field],a[field],b[field],{present:id => members[field].has(id)})]))};
    for (const key of keysOf(settings(a),settings(b))) {
      if (equal(a[key],b[key])) continue;
      if (!equal(now[key],b[key])) throw changedSince();
      if (own(a,key)) group[key] = clone(a[key]); else delete group[key];
    }
    return keep(group);
  });
  for (const {index,value} of [...before].sort(byIndex)) {
    if (left.has(value.id)) continue;
    const group = {...clone(value),...Object.fromEntries(listed(value).map(field => [field,value[field].filter(id => members[field].has(id))]))};
    groups.splice(Math.min(index,groups.length),0,...keep(group));
  }
  setOccurrenceGroups(board,groups);
}

function onlyStacking(before, after) {
  const left = byId(after);
  return before.length === after.length && before.every(({value}) => left.has(value.id) &&
    [...keysOf(value,left.get(value.id))].every(key => key === 'z' || equal(value[key],left.get(value.id)[key])));
}

// What the checks refuse now was fine when the step was made, so somebody changed it since.
export function checked(action) {
  try { return action(); }
  catch (error) { throw error.newer || !(error.status >= 400 && error.status < 500) ? error : changedSince(); }
}

// `entry` is one board of a validated receipt. `whole` refuses when a card is gone: a
// card that moved between boards is one card, not two that can go their own way.
export function undoBoardStep(board, items, entry, {whole = false, may} = {}) {
  const original = {...board,items};
  const arranged = typeof entry.after.hash === 'string';
  const things = side => ({placements:arranged && entry[side].placements || [],decorations:entry.decorationIds && entry[side].decorations || [],groups:entry.groupIds && entry[side].groups || []});
  const was = things('before'), left = things('after');
  const recorded = side => insideOf(side.decorations.map(record => record.value));
  const step = {items,missing:{placement:0,decoration:0},children:[],taken:{placement:new Set(),decoration:new Set()},
    nowInside:insideOf(board.decorations),wasInside:recorded(was),leftInside:recorded(left),
    nowGrouped:groupedIn(board.groups || []),leftGrouped:groupedIn(left.groups.map(record => record.value)),
    stackingOnly:onlyStacking(was.placements,left.placements) && onlyStacking(was.decorations,left.decorations)};
  const placements = mergeThings(board.placements,was.placements,left.placements,step,'placement');
  const decorations = mergeThings(board.decorations,was.decorations,left.decorations,step,'decoration');
  if (whole && step.missing.placement) throw changedSince();
  board.placements = placements;
  board.decorations = decorations;

  // An arrow somebody drew to a thing this step takes away stays where it was.
  const ownLines = new Set(entry.decorationIds || []);
  board.decorations = board.decorations.map(line => {
    const ends = line.type !== 'line' || ownLines.has(line.id) ? [] : ['from','to'].filter(key =>
      step.taken.placement.has(line[key]?.placementId) || step.taken.decoration.has(line[key]?.decorationId));
    if (!ends.length) return line;
    const at = resolveLine(line,original);
    return {...line,...Object.fromEntries(ends.map(key => [key,{...line[key],fallback:{x:at[key].x,y:at[key].y}}]))};
  });

  // An end this step puts back on a thing that is gone by now stays where it was then.
  const wasLines = byId(was.decorations), leftLines = byId(left.decorations);
  board.decorations = board.decorations.map(line => {
    const a = wasLines.get(line.id), b = leftLines.get(line.id), at = entry.before.ends?.[line.id];
    if (!a || line.type !== 'line') return line;
    const ends = ['from','to'].filter(key => attached(a[key]) && equal(attachedTo(line[key]),attachedTo(a[key])) &&
      !equal(attachedTo(a[key]),attachedTo(b?.[key])) && resolveLine(line,{...board,items})[key].detached);
    if (ends.some(key => !at?.[key] && !line[key].fallback)) throw changedSince();
    return ends.some(key => at?.[key]) ? {...line,...Object.fromEntries(ends.filter(key => at?.[key]).map(key => [key,{...line[key],fallback:clone(at[key])}]))} : line;
  });

  const members = new Map([...board.decorations.map(value => [`decoration:${value.id}`,value]),
    ...board.placements.filter(value => isActiveContainerPlacement(value,items)).map(value => [`placement:${value.id}`,value])]);
  const present = child => members.has(containerChildKey(child));
  for (const [id,before,after] of step.children) {
    const parent = board.decorations.find(value => value.id === id);
    parent.container.children = mergeList(parent.container.children,before,after,{key:containerChildKey,strict:true,present});
  }
  // A container that comes back takes its children in again. Deleted ones stay deleted,
  // and one that somebody moved meanwhile refuses instead of snapping back.
  const leftThings = byId(left.decorations), returned = was.decorations.map(({value}) => value).filter(value => value.container && !leftThings.get(value.id)?.container);
  for (const {id} of returned) {
    const parent = board.decorations.find(value => value.id === id);
    const children = parent ? containerChildren(parent) : [], kept = children.filter(present);
    if (kept.length === children.length) continue;
    // One this version does not know comes back exactly as it was, or not at all.
    try { validateContainer(parent); } catch { throw changedSince(); }
    parent.container.children = kept;
  }
  if (!equal(entry.before.reviewOrder,entry.after.reviewOrder)) {
    const active = new Set(board.placements.filter(live).map(value => value.id));
    board.reviewOrder = mergeList(board.reviewOrder,entry.before.reviewOrder,entry.after.reviewOrder,{present:id => active.has(id)});
  }
  if (entry.groupIds) mergeGroups(board,was.groups,left.groups);

  const settled = checked(() => layoutContainers(board,items,undefined,undefined,409,{board:original,items,may}));
  const settledAt = new Map([...settled.decorations.map(value => [`decoration:${value.id}`,value]),...settled.placements.map(value => [`placement:${value.id}`,value])]);
  for (const {id} of returned) for (const child of containerChildren(board.decorations.find(value => value.id === id) || {})) {
    const key = containerChildKey(child), now = members.get(key), then = settledAt.get(key);
    if (now && (now.x !== then.x || now.y !== then.y)) throw changedSince();
  }
  board.placements = settled.placements;
  board.decorations = settled.decorations;
  checked(() => validateOccurrenceGroups(board,409,original,may));
}

// Where the attached ends of these lines are, by line ID.
export function attachedEnds(board, items, ids) {
  return Object.fromEntries(board.decorations.filter(line => ids.has(line.id) && line.type === 'line').flatMap(line => {
    const at = resolveLine(line,{...board,items});
    const ends = ['from','to'].filter(key => attached(line[key]) && !at[key].detached).map(key => [key,{x:at[key].x,y:at[key].y}]);
    return ends.length ? [[line.id,Object.fromEntries(ends)]] : [];
  }));
}
// What is written in a card and on its board: fingerprints of its words and of the notes
// (`noted`: there is one), and the items and boards that may have comments. Stars, dates
// and build states are not words.
export function writtenIn(state, itemId) {
  const bare = ({updatedAt,changed,review,build,...rest}) => rest, parts = [], notes = [], seen = new Set(), boardIds = [];
  const print = value => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0,16);
  const add = id => {
    const item = state.items[id], board = state.boards[item?.childBoardId];
    if (!item || seen.has(id)) return;
    seen.add(id);
    parts.push(bare(item));
    if (item.review?.note?.trim()) notes.push([id,item.review.note]);
    if (board) { boardIds.push(board.id); parts.push(bare(board)); board.placements.filter(live).forEach(entry => add(entry.itemId)); }
  };
  add(itemId);
  return {words:print(parts),notes:print(notes),noted:notes.length > 0,itemIds:[...seen],boardIds};
}
// The cards that `next` shows and `previous` does not, by their records.
export function shownCards(previous = [], next = []) {
  const before = new Set(previous.filter(({value}) => live(value)).map(({value}) => value.id));
  return next.map(({value}) => value).filter(value => live(value) && !before.has(value.id));
}
