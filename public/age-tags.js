// One age tag per card, the same on a board (Canvas and Grid) and on Home.
// Wording, grouping and placement are pure functions of the dates, the saved
// geometry and the zoom; nothing here reads layout from the page.
//   - A date never appears without its day unless it is today or yesterday.
//   - The newest group is marked; a mark that would cover most cards marks nothing.
//   - Cards that would all read the same carry no tags; the caller says it once. If the
//     caller cannot say it, the cards keep their tags: some date is always in view.
//   - A tag sits on the card's top edge and never covers a name, a control or
//     another card. Without room it shortens to the day, then goes; the newest
//     keeps a dot, and then no older card shows a date that would pass for the newest.
import {classify,toDate,exactDate,calendarDaysBetween} from './relative-dates.js';
import {decorationBounds} from './whiteboard-geometry.js';

const TEN_MIN = 10 * 60e3, MIN = 60e3;
const clean = text => text.replace(/[\u202f\u00a0]/g, ' ');
const formatters = new Map();
const format = (date, options) => {
  const key = JSON.stringify(options);
  if (!formatters.has(key)) formatters.set(key, new Intl.DateTimeFormat((typeof navigator !== 'undefined' && navigator.language) || 'en-US', options));
  return clean(formatters.get(key).format(date));
};
const clock = date => format(date, {hour:'numeric', minute:'2-digit'});
const cap = text => text.charAt(0).toLocaleUpperCase() + text.slice(1);

/** One date in its three lengths: the full label, the day alone, and the day and clock apart (list columns). */
export function ageWords(value, now = new Date()) {
  const date = toDate(value);
  if (!date) return null;
  const {rule, label} = classify(date, now), full = cap(label);
  if (['now', 'min', 'hour'].includes(rule)) return {rule, date, full, day:calendarDaysBetween(now, date) > 0 ? 'Yesterday' : 'Today', main:full, sub:''};
  if (rule === 'yesterday' || rule === 'weekday') {
    const day = rule === 'yesterday' ? full.slice(0, full.indexOf(',')) || full : format(date, {weekday:'short'});
    return {rule, date, full, day, main:day, sub:clock(date)};
  }
  return {rule, date, full, day:full, main:full, sub:''};
}
/** Labels for dates shown together: two that would read the same day also get the time. */
export function ageLabels(values, now = new Date()) {
  const words = values.map(value => ageWords(value, now)), seen = new Map();
  for (const word of words) if (word) seen.set(word.full, (seen.get(word.full) || 0) + 1);
  return words.map(word => {
    if (!word || seen.get(word.full) < 2 || !['hour', 'date', 'year'].includes(word.rule)) return word;
    const time = clock(word.date), day = word.rule === 'hour' ? word.day : word.full;
    return {...word, full:`${day}, ${time}`, main:day, sub:time};
  });
}
/** Which ids carry the newest mark. Entries: {id, at}. */
export function newestGroup(entries) {
  const dated = entries.map(entry => ({id:entry.id, time:toDate(entry.at)?.getTime()})).filter(entry => Number.isFinite(entry.time));
  if (!dated.length) return new Set();
  const top = Math.max(...dated.map(entry => entry.time));
  let group = dated.filter(entry => top - entry.time <= TEN_MIN);
  if (group.length > dated.length / 3) group = dated.filter(entry => Math.floor(entry.time / MIN) === Math.floor(top / MIN));
  return group.length > dated.length / 2 ? new Set() : new Set(group.map(entry => entry.id));
}
/** The plan for one set of cards: labels, the newest group, and a sentence when every card reads the same.
 *  Entries: {id, changed:{at, basis}}. whole: the board they are on, {changed, createdAt, drawn}; a
 *  sentence about everything on it must be true of it. '' means there is none, so the tags must show. */
export function planAges(entries, now = new Date(), whole = null) {
  const dated = entries.filter(entry => toDate(entry.changed?.at));
  const labels = ageLabels(dated.map(entry => entry.changed.at), now);
  const tags = new Map(dated.map((entry, index) => [entry.id, {...labels[index], newest:false, uncertain:entry.changed.basis === 'atMost'}]));
  const uniform = dated.length > 0 && new Set(labels.map(label => label.full)).size === 1;
  const newest = uniform ? new Set() : newestGroup(dated.map(entry => ({id:entry.id, at:entry.changed.at})));
  for (const id of newest) tags.get(id).newest = true;
  return {tags, uniform, summary:uniform ? sameWords(dated, now, whole) : ''};
}
// The one sentence for cards that all read the same: "All changed Oct 20, 7:04 AM".
function sameWords(entries, now, whole) {
  // A minute that is not true of the whole board may still be true as a day.
  return allChanged(entries, at => { const words = ageWords(at, now); return words && ['date', 'year'].includes(words.rule) ? `${words.full}, ${clock(words.date)}` : inSentence(words); }, whole)
    || (whole ? sameDayWords(entries, whole, now) : '');
}
/** Cards that share one day: "All changed Oct 21", or "Cards all Oct 21 · board changed Nov 6" when the
 *  board changed on a later day. '' when neither is true. */
export function sameDayWords(entries, whole = null, now = new Date()) {
  const all = allChanged(entries, at => dayWords(at, now), whole);
  const cards = dayWords(entries[0]?.changed.at, now), board = dayWords(whole?.changed?.at, now);
  if (all || !cards || !board || cards === board) return all;
  if (entries.some(entry => dayWords(entry.changed.at, now) !== cards || toDate(entry.changed.at) > toDate(whole.changed.at))) return '';
  return `${entries.length > 1 ? 'Cards all' : 'Card'} ${entries.some(entry => entry.changed.basis === 'atMost') ? 'by ' : ''}${cards} · board changed ${whole.changed.basis === 'atMost' ? 'by ' : ''}${board}`;
}
/** When no card can show a date: "Last changed Nov 21". */
export function lastChanged(changed, now = new Date()) {
  const words = ageWords(changed?.at, now);
  return words ? `Last changed ${changed.basis === 'atMost' ? `by ${dayWords(changed.at, now)}` : inSentence(words)}` : '';
}
const inSentence = words => !words ? '' : /^(Yesterday|Just now)/.test(words.full) ? words.full.charAt(0).toLowerCase() + words.full.slice(1) : words.full;
/** The day alone, as it reads inside a sentence. */
export function dayWords(at, now = new Date()) { const day = ageWords(at, now)?.day || ''; return /^(Today|Yesterday)$/.test(day) ? day.toLowerCase() : day; }
/** "All changed X", "All changed by X" when some part is only known to be no later, or '' when it
 *  is not true of the whole board. Drawings have no dates: their board's says how late they can be,
 *  and its creation how early. */
export function allChanged(entries, textOf, whole = null) {
  const text = textOf(entries[0].changed.at);
  if (!text || whole && textOf(whole.changed?.at) !== text) return '';
  const unsure = [...entries, ...(whole ? [whole] : [])].some(entry => entry.changed.basis === 'atMost') || !!whole?.drawn && textOf(whole.createdAt) !== text;
  if (unsure && /ago$|^just now/.test(text)) return '';
  return `${entries.length > 1 ? 'All changed' : 'Changed'} ${unsure ? 'by ' : ''}${text}`;
}

// ---- Words for hover and for assistive technology ----
const verb = changed => changed?.basis === 'atMost' ? 'No later than' : 'Changed';
/** Hover: the exact change, what inside moved it, and when it was made. */
export function ageTip(changed, createdAt) {
  if (!toDate(changed?.at)) return '';
  return [`${verb(changed)} ${exactDate(changed.at)}`,
    changed.via?.title ? `Newest inside: ${changed.via.title}` : '',
    toDate(createdAt) ? `Created ${exactDate(createdAt)}` : ''].filter(Boolean).join('\n');
}
/** The tail of a card button's name: ", newest, changed November 22, 2026, 2:46 PM". */
export function ageName(changed, newest = false) {
  const date = toDate(changed?.at);
  if (!date) return '';
  return `${newest ? ', newest' : ''}, ${changed.basis === 'atMost' ? 'changed no later than' : 'changed'} ${format(date, {dateStyle:'long', timeStyle:'short'})}`;
}
/** What a board holds, in the same words on its card, on Home and in the panel. */
export function holds(items, drawn) {
  const count = Number(items) || 0;
  return count ? `${count} ${count === 1 ? 'item' : 'items'}` : Number(drawn) ? 'Drawings only' : 'No items yet';
}

// ---- Placement ----
export const TAG = {height:22, pad:18, gap:3, inset:6, dot:12};
const FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, sans-serif';
const widths = new Map();
let ruler = null;
export function tagWidth(text, newest) {
  const key = `${newest ? 1 : 0}${text}`;
  if (!widths.has(key)) {
    ruler ||= typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d');
    if (ruler) { ruler.font = `${newest ? 600 : 500} 12.5px ${FONT}`; ruler.fontVariantNumeric = 'tabular-nums'; }
    widths.set(key, Math.ceil(ruler ? ruler.measureText(text).width : text.length * 7) + TAG.pad + 2);
  }
  return widths.get(key);
}
const hits = (a, b) => a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
/** Text and paper drawn on the board that a tag must not cover. A plain region or container only counts for its label. */
export function drawnObstacles(board, overrides) {
  const boxes = [];
  for (const drawing of board.decorations || []) {
    if (drawing.type === 'line') continue;
    let box;
    try { box = decorationBounds(drawing, board, overrides); } catch { continue; }
    if (!box) continue;
    const {x, y, width, height} = box;
    if (drawing.type === 'region' && !drawing.shape) { if (String(drawing.text || '').trim()) boxes.push({x:x + 10, y:y + 10, width:Math.min(width - 20, 20 + String(drawing.text).length * 8), height:32}); }
    else if (drawing.type === 'region') { if (String(drawing.text || '').trim()) boxes.push({x:x + width * .15, y:y + height * .3, width:width * .7, height:height * .4}); }
    else if (String(drawing.text || '').trim() || drawing.sticker) boxes.push({x, y, width, height});
  }
  return boxes;
}
/** Choose each card's tag at one zoom. Cards: {id,x,y,width,height} in board units.
 *  Returns tags: id -> {form:'full'|'day'|'mark'|'dot'|'none', text, spot?}; dated: whether any shows a date;
 *  sameDay: the day, when it is the only one left to say. The caller then says it; if it cannot, it asks again with
 *  fold:false and the cards keep it. */
export function layoutAges(cards, tags, {zoom = 1, obstacles = [], fold = true} = {}) {
  const z = Math.max(.01, zoom), up = Math.max(1, z), chrome = Math.min(2.4, 1 / z);
  const placed = [], out = new Map();
  const free = (card, box) => !cards.some(other => other !== card && hits(box, other)) && !obstacles.some(other => hits(box, other)) && !placed.some(other => hits(box, other));
  const left = -9 + 22 * chrome + TAG.gap * up / z;
  const line = (card, width, height) => ({x:card.x + left, y:card.y + Math.min(TAG.inset, card.height / 5) - height * up / z, width:width * up / z, height:height * up / z});
  // The newest choose first, so a neighbour's date can never take their room.
  const order = [...cards].sort((a, b) => Number(!!tags.get(b.id)?.newest) - Number(!!tags.get(a.id)?.newest));
  for (const card of order) {
    const tag = tags.get(card.id);
    if (!tag) continue;
    const forms = tag.newest
      ? [['full', `Newest · ${tag.full}`], ['full', `Newest · ${tag.day}`], ['mark', tag.day]]
      : [['full', tag.full], ['day', tag.day]];
    let choice = null;
    for (const [form, text] of forms) {
      const box = line(card, tagWidth(text, tag.newest), TAG.height);
      if (box.x + box.width > card.x + card.width + 2 / z || !free(card, box)) continue;
      choice = {form, text}; placed.push(box); break;
    }
    if (!choice && tag.newest) {
      const size = TAG.dot / z, away = 3 / z;
      const spots = {top:{x:card.x + Math.min(left, Math.max(0, card.width - size)), y:card.y + Math.min(TAG.inset, card.height / 5) - size},
        right:{x:card.x + card.width + away, y:card.y}, left:{x:card.x - size - away, y:card.y},
        below:{x:card.x, y:card.y + card.height + away}, inside:{x:card.x + card.width - size, y:card.y}};
      const spot = Object.keys(spots).find(name => name === 'inside' || free(card, {...spots[name], width:size, height:size}));
      placed.push({...spots[spot], width:size, height:size}); choice = {form:'dot', text:'', spot};
    }
    out.set(card.id, choice || {form:'none', text:''});
  }
  // An older date must not stand alone while the newest has none: it would read as the board's newest.
  const day = tag => tag.date.toDateString(), last = [...tags.values()].reduce((a, b) => a && a.date > b.date ? a : b, null);
  const front = [...out].filter(([id]) => tags.get(id).newest), lead = front.length ? front : [...out].filter(([id]) => day(tags.get(id)) === day(last));
  if (lead.length && !lead.some(([, tag]) => tag.text)) for (const [id, tag] of out) if (tag.text) out.set(id, {form:'none', text:''});
  // Days that all read alike separate nothing: keep the newest mark and say the day once.
  const plain = [...out].filter(([, tag]) => ['full', 'day'].includes(tag.form)).filter(([id]) => !tags.get(id).newest);
  const days = new Set([...tags.values()].map(tag => tag.day));
  let sameDay = '';
  if (fold && tags.size > 1 && days.size === 1 && plain.length && plain.every(([id, tag]) => tag.text === tags.get(id).day && tag.text !== tags.get(id).full)) {
    sameDay = [...days][0];
    for (const [id] of plain) out.set(id, {form:'none', text:''});
  }
  return {tags:out, sameDay, dated:[...out.values()].some(tag => tag.text)};
}

/** The empty tag a card carries in its markup; applyAges fills it. */
export const ageTagHTML = '<span class="age-tag" data-age aria-hidden="true" hidden></span>';
/** Write a layout onto the tags already in the page. */
export function applyAges(root, layout, tags, tipFor, key = 'placement') {
  for (const el of root.querySelectorAll('[data-age]')) {
    const id = el.closest(`[data-${key}]`)?.getAttribute(`data-${key}`), choice = layout.get(id), tag = tags.get(id);
    const shown = !!choice && choice.form !== 'none';
    if (el.hidden === shown) el.hidden = !shown;
    if (!shown) { if (el.textContent) el.textContent = ''; continue; }
    const name = `age-tag${tag.newest ? ' is-newest' : ''}${choice.form === 'dot' ? ` is-dot at-${choice.spot}` : ''}`;
    if (el.className !== name) el.className = name;
    if (el.textContent !== choice.text) el.textContent = choice.text;
    const tip = tipFor(id) || '';
    if (el.dataset.ageTip !== tip) el.dataset.ageTip = tip;
  }
}
