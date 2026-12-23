// The order Next and Previous follow, on a board and in an opened Tinka. No DOM, so tests can
// share it.
//
// A board always has a saved `reviewOrder`: every new placement is added to its end, exactly as it
// is to `placements`. A list that still runs in the order of adding was therefore never set by
// anyone, and Next goes by what is seen on the board. Any other order was set on purpose and stays
// in force. What is added later comes at its end, as before: nothing saved tells a later Tinka
// from one that was put last on purpose.
export function orderIsSet(board) {
  const active = (board?.placements || []).filter(isHere).map(p => p.id), here = new Set(active);
  const order = (board?.reviewOrder || []).filter(id => here.has(id)), listed = new Set(order);
  // Tinka never leaves a placement out itself, so a shorter list was chosen too.
  return order.length > 0 && (listed.size < active.length || order.some((id, index) => id !== active[index]));
}

// The placement IDs to step through: a set order, then whatever it leaves out, as seen. `shown`
// (a Set of placement IDs) leaves out what the board's filters hide.
export function stepSequence(board, shown = null) {
  if (!orderIsSet(board)) return readingOrder(board, shown);
  const seen = new Set(readingOrder(board, shown)), order = board.reviewOrder.filter(id => seen.has(id));
  return [...new Set([...order, ...seen])];
}

const isHere = placement => !placement.removedAt && !placement.deletedAt;
const right = box => box.x + box.width, bottom = box => box.y + box.height;
const middleX = box => box.x + box.width / 2, middleY = box => box.y + box.height / 2;
const size = box => box.width * box.height;
const spans = (from, to, at) => at >= from && at <= to;
const holds = (outer, box) => spans(outer.x, right(outer), middleX(box)) && spans(outer.y, bottom(outer), middleY(box));
const least = (items, of) => items.reduce((value, item) => Math.min(value, of(item)), Infinity);
const most = (items, of) => items.reduce((value, item) => Math.max(value, of(item)), -Infinity);
const boxOf = ({id, x, y, width, height}) => ({id, x, y, width, height});

// Reading order as seen: area by area, top to bottom and then left to right, and row by row inside
// each. An area is a container, a group, or a region that Tinkas lie on; one can lie in another.
export function readingOrder(board, shown = null) {
  const tiles = new Map((board?.placements || []).filter(p => isHere(p) && (!shown || shown.has(p.id))).map(p => [p.id, boxOf(p)]));
  const drawings = new Map(), containerOf = new Map(), groupOf = new Map(), groups = [];
  for (const d of board?.decorations || [])
    if (d.container || d.type === 'region') drawings.set(d.id, {...boxOf(d), items: [], region: !d.container});
  for (const d of board?.decorations || [])
    for (const child of d.container?.children || [])
      containerOf.set(typeof child === 'string' ? drawings.get(child) : tiles.get(child.placementId), drawings.get(d.id));
  for (const group of board?.groups || []) {
    const members = [...(group.placementIds || []).map(id => tiles.get(id)), ...(group.decorationIds || []).map(id => drawings.get(id))].filter(Boolean);
    if (!members.length) continue;
    const x = least(members, m => m.x), y = least(members, m => m.y);
    const area = {x, y, width: most(members, right) - x, height: most(members, bottom) - y, items: []};
    groups.push(area);
    for (const member of members) groupOf.set(member, area);
  }
  // A box belongs to its container, else to the smallest region it lies on, else to its group.
  // What is grouped looks for a region inside the group only; the group as a whole looks outside it.
  const regions = [...drawings.values()].filter(d => d.region).sort((a, b) => size(a) - size(b));
  const parentOf = box => containerOf.get(box) ||
    regions.find(r => r !== box && size(r) > size(box) && holds(r, box) &&
      (groupOf.has(box) ? groupOf.get(r) === groupOf.get(box) : groupOf.get(r) !== box)) || groupOf.get(box);
  const top = {items: []}, parents = new Map();
  for (const box of [...drawings.values(), ...groups, ...tiles.values()]) {
    let parent = parentOf(box) || top;
    for (let up = parent; up; up = parents.get(up)) if (up === box) { parent = top; break; }
    parents.set(box, parent);
    parent.items.push(box);
  }
  const filled = box => !box.items || box.items.some(filled);
  const read = area => arrange(area.items.filter(filled)).flatMap(item => item.items ? read(item) : [item.id]);
  return read(top);
}

// Boxes in one area, in reading order: bands that nothing crosses, top to bottom. In a band, one
// thing about as tall as all of it stands beside the rest, so what is left of it comes first and
// what is right of it after. Everything else goes row by row.
function arrange(items) {
  return bands(items).flatMap(band => {
    const lines = rows(band);
    if (lines.length === 1) return lines[0];
    const height = most(band, bottom) - least(band, b => b.y);
    for (const tall of band.filter(b => b.height >= height * .6)) {
      const others = band.filter(b => b !== tall), slack = b => Math.min(b.width, tall.width) * .1;
      const before = others.filter(b => right(b) <= tall.x + slack(b)), after = others.filter(b => b.x >= right(tall) - slack(b));
      if (before.length + after.length === others.length) return [...arrange(before), tall, ...arrange(after)];
    }
    return lines.flat();
  });
}

const downward = (a, b) => a.y - b.y || a.x - b.x;

// Neighbors in a band may overlap a little, as uneven rows do.
function bands(items) {
  const out = [];
  let end = -Infinity, last = null;
  for (const item of [...items].sort(downward)) {
    if (!last || item.y >= end - Math.min(item.height, last.height) * .2) out.push([]);
    out.at(-1).push(item);
    if (bottom(item) > end || out.at(-1).length === 1) { end = bottom(item); last = item; }
  }
  return out;
}

// A row is what starts at nearly the same height as its topmost box, or is centered on it.
function rows(items) {
  const out = [];
  let left = [...items].sort(downward);
  while (left.length) {
    const first = left[0], row = [], rest = [];
    for (const item of left)
      (item.y - first.y <= Math.min(first.height, item.height) / 2 ||
        spans(first.y, bottom(first), middleY(item)) && spans(item.y, bottom(item), middleY(first)) ? row : rest).push(item);
    out.push(row.sort((a, b) => a.x - b.x || a.y - b.y));
    left = rest;
  }
  return out;
}
