// The panel's rows and headings. Pure: data in, markup out.
import {escape as esc} from './workspace.js';
import {ageLabels, ageTip, ageName, holds} from './age-tags.js';
import {toDate, calendarDaysBetween, exactDate} from './relative-dates.js';
import {pictureHTML, pictureOf} from './navigator-pictures.js';

export const svg = body => `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">${body}</svg>`;
export const ICON = {
  sidebar:'<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M9.5 4.5v15"/>',
  search:'<circle cx="10.5" cy="10.5" r="6"/><path d="m15 15 5 5"/>',
  pin:'<path d="M9 4h6l-1 5 3.5 3.5h-11L10 9z"/><path d="M12 12.5V20"/>',
  right:'<path d="m9.5 6 6 6-6 6"/>', down:'<path d="m6 9.5 6 6 6-6"/>',
  shared:'<path d="M9 7h8v8M17 7 7 17"/>',
};
export const boardURL = (id, from) => `/boards/${encodeURIComponent(id)}/${from ? `?from=${encodeURIComponent(from)}` : ''}`;
const revealURL = (boardId, placementId) => `${boardURL(boardId)}${placementId ? `?reveal=${encodeURIComponent(placementId)}` : ''}`;
const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const PLAIN = 6;

/** The heading a date belongs under: Today, Yesterday, Past week, then its month. */
export function section(value, now = new Date()) {
  const date = toDate(value);
  if (!date) return 'No date';
  const days = calendarDaysBetween(now, date);
  return days <= 0 ? 'Today' : days === 1 ? 'Yesterday' : days < 7 ? 'Past week'
    : date.toLocaleDateString(undefined, date.getFullYear() === now.getFullYear() ? {month:'long'} : {month:'long', year:'numeric'});
}
const fold = text => String(text ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
/** Highlight the search's own words, whatever their case or accents. */
export function highlight(text, terms = []) {
  text = String(text ?? '');
  if (!terms.length) return esc(text);
  let folded = ''; const at = [];
  for (let i = 0; i < text.length; i++) for (const letter of fold(text[i])) { folded += letter; at.push(i); }
  const on = new Array(text.length).fill(false);
  for (const term of terms) for (let from = term ? folded.indexOf(term) : -1; from >= 0; from = folded.indexOf(term, from + term.length)) for (let i = at[from]; i <= at[from + term.length - 1]; i++) on[i] = true;
  let out = '';
  for (let i = 0; i < text.length;) { let end = i; while (end < text.length && on[end] === on[i]) end++; out += on[i] ? `<mark>${esc(text.slice(i, end))}</mark>` : esc(text.slice(i, end)); i = end; }
  return out;
}

const when = (label, changed, createdAt) => label
  ? `<time class="navigator-when" data-age-tip="${esc(ageTip(changed, createdAt))}">${esc(label.main)}${label.sub ? `<small>${esc(label.sub)}</small>` : ''}</time>` : '<span></span>';
const inside = trail => trail?.length ? `in ${trail.map(place => place.title).join(' / ')}` : '';
const line = (text, terms, dim = false, wrap = false) => text ? `<span class="navigator-line${dim ? ' is-dim' : ''}${wrap ? ' is-wrap' : ''}"${wrap ? '' : ` title="${esc(text)}"`}>${highlight(text, terms)}</span>` : '';

/** What happened on a board, in one line. */
export function says(entry) {
  const {total = 0, counts = {}, rows = [], changed = {}} = entry, what = changed.what || [];
  const verb = counts.added === total ? 'Added' : counts.edited === total ? 'Edited' : 'Changed';
  if (total > 1) return `${verb} ${total} Tinkas`;
  if (total === 1) return `${verb} ${rows[0]?.title || '1 Tinka'}`;
  if (entry.preview?.kind === 'board' && !entry.preview.tiles?.length) return holds(0, entry.board.drawnCount);
  if (entry.boardAdded || what.includes('created')) return 'Added this board';
  return what.includes('added') ? 'Brought in from another board' : what.includes('drawings') ? 'Changed drawings on the board' : what.includes('removed') ? 'Removed something from the board'
    : what.includes('renamed') ? 'Renamed' : what.includes('edited') ? 'Changed its description' : 'Changed or rearranged';
}
function recentRow(entry, label, {boardId, open}) {
  const {board, total = 0, rows = [], placementIds = []} = entry, here = board.id === boardId, several = total > 1;
  const labels = several && open ? ageLabels(rows.map(row => row.changed.at)) : [];
  const run = several && open ? `<ul class="navigator-run" id="navigator-run-${esc(board.id)}">${rows.map((row, i) => `<li><a href="${esc(revealURL(board.id, row.placementId))}" data-nav-row data-nav-board="${esc(board.id)}" data-nav-placement="${esc(row.placementId || '')}">${pictureHTML(row.preview, {id:row.id, title:row.title})}<span class="navigator-run-name">${esc(row.title)}<span class="sr-only">${esc(ageName(row.changed))}</span></span><time data-age-tip="${esc(ageTip(row.changed))}">${esc(labels[i]?.sub || labels[i]?.main || '')}</time></a></li>`).join('')}${total > rows.length ? `<li><a href="${esc(revealURL(board.id, placementIds[0]))}" data-nav-row data-nav-board="${esc(board.id)}" data-nav-run="${esc(board.id)}"><span></span><span class="navigator-run-name">${total - rows.length} more on the board</span></a></li>` : ''}</ul>` : '';
  const picture = total ? pictureOf(rows.map(row => row.preview && {...row.preview, itemId:row.id})) : entry.preview, text = says(entry);
  return `<article class="navigator-row${here ? ' is-here' : ''}" data-nav-key="recent-${esc(board.id)}">${pictureHTML(picture, {title:rows[0]?.title, board:true})}<div class="navigator-text"><a class="navigator-go is-place" href="${esc(revealURL(board.id, placementIds[0]))}" data-nav-row data-nav-board="${esc(board.id)}" data-nav-run="${esc(board.id)}"${here ? ' aria-current="page"' : ''}>${esc(board.title)}<span class="sr-only">${esc(ageName(entry.changed))}</span></a>${several ? `<button type="button" class="navigator-open-run" data-nav-row data-nav-open="${esc(board.id)}" aria-expanded="${open}"${open ? ` aria-controls="navigator-run-${esc(board.id)}"` : ''}><span>${esc(text)}</span>${svg(open ? ICON.down : ICON.right)}</button>` : line(text)}${line(inside(board.trail), [], true)}</div>${when(label, entry.changed)}${run}</article>`;
}
/** A Tinka or a board, in This board and in search results. */
function plainRow(row, label, {boardId, terms = [], listing = false, lit}) {
  const board = row.type === 'board', placement = row.place?.placementId || '', here = board && row.id === boardId;
  const target = board ? row.id : row.place?.boardId || '', drawing = row.match?.decorationId || '';
  const href = target ? board ? boardURL(row.id) : revealURL(target, placement) : row.url;
  const holding = board && !row.legacy ? holds(row.itemCount, row.drawnCount) : '';
  const place = listing ? '' : inside(row.trail) + (row.placeCount > 1 ? ` and ${plural(row.placeCount - 1, 'more place')}` : '');
  const text = row.match && !row.match.name && row.match.text ? `${row.match.in === 'drawn' ? 'Text on the board: ' : ''}${row.match.text}` : '';
  const other = row.cardTitle && terms.some(term => fold(row.cardTitle).includes(term) && !fold(row.title).includes(term)) ? `Its card says ${row.cardTitle}` : '';
  return `<article class="navigator-row${here && !listing ? ' is-here' : ''}${lit?.has(placement) ? ' is-selected' : ''}" data-nav-key="${esc(row.type)}-${esc(row.id)}"${row.here && placement ? ` data-nav-point="${esc(placement)}"` : ''}>${pictureHTML(row.preview, {id:row.id, title:row.title, board})}<div class="navigator-text"><a class="navigator-go${board ? ' is-place' : ''}" href="${esc(href)}" data-nav-row${target ? ` data-nav-board="${esc(target)}"` : ''}${!board && placement ? ` data-nav-placement="${esc(placement)}"` : ''}${drawing ? ` data-nav-drawing="${esc(drawing)}"` : ''}${here ? ' aria-current="page"' : ''}>${highlight(row.title, terms)}<span class="sr-only">${esc(ageName(row.changed))}</span></a>${line([holding, place].filter(Boolean).join(' · '), terms)}${line(other, terms, true)}${line(text, terms, true, true)}</div>${when(label, row.changed, row.createdAt)}</article>`;
}
/** Newest rows open under a day or month heading; everything older folds to one line per
 *  section, so 40 and 300 boards read alike. A handful of rows needs no headings. */
export function timed(rows, {budget, unfolded, row, now = new Date(), lead = null}) {
  const labels = ageLabels(rows.map(entry => entry.changed?.at), now), groups = [];
  rows.forEach((entry, i) => { const name = section(entry.changed?.at, now); if (groups.at(-1)?.name !== name) groups.push({name, rows:[]}); groups.at(-1).rows.push([entry, labels[i]]); });
  const plain = rows.length <= PLAIN; let left = budget;
  const foldLine = (name, text, count = '') => `<button type="button" class="navigator-fold" data-nav-row data-nav-unfold="${esc(name)}">${esc(text)}<i>${count}</i>${svg(ICON.right)}</button>`;
  const head = name => `<h3 class="navigator-heading-line">${esc(name)}</h3>`, say = lead || (name => name);
  return (plain && lead ? head(lead()) : '') + groups.map((group, i) => {
    const opened = unfolded.has(group.name), shown = opened ? group.rows.length : Math.min(left, group.rows.length), rest = group.rows.length - shown;
    if (!opened) left -= shown;
    if (!shown) return foldLine(group.name, group.name, group.rows.length);
    return `${plain ? '' : head(i ? group.name : say(group.name))}${group.rows.slice(0, shown).map(([entry, label]) => row(entry, label)).join('')}${rest ? foldLine(group.name, `${rest} more in ${group.name}`) : ''}`;
  }).join('');
}
// Under your own rows, the first heading says what the rest is about.
const changed = name => !name ? 'Changed lately' : /^(Today|Yesterday)$/.test(name) ? `Changed ${name.toLowerCase()}` : name === 'No date' ? name : `Changed in ${name === 'Past week' ? 'the past week' : name}`;
const seen = at => { const [label] = ageLabels([at]); return label ? `<time class="navigator-when" title="${esc(exactDate(at))}">${esc(label.main)}${label.sub ? `<small>${esc(label.sub)}</small>` : ''}</time>` : '<span></span>'; };
/** The boards you were on last. The first is one key away: Enter in the empty search field. */
export const placesMarkup = places => places.length ? `<h3 class="navigator-heading-line">Where you were</h3>${places.map((place, i) => {
  const text = [place.place ? `At ${place.place}` : '', place.fresh.length ? `${place.fresh.length} new since` : ''].filter(Boolean).join(' · ');
  return `<article class="navigator-row" data-nav-key="place-${esc(place.id)}">${pictureHTML(place.preview, {title:place.title, board:true})}<div class="navigator-text"><a class="navigator-go is-place" href="${esc(boardURL(place.id))}" data-nav-row data-nav-place data-nav-board="${esc(place.id)}">${esc(place.title)}</a>${line(text, [], true)}${i ? '' : '<kbd class="tk-kbd navigator-enter" aria-hidden="true">↵</kbd>'}</div>${seen(new Date(place.at))}</article>`;
}).join('')}<button type="button" class="navigator-fold" data-nav-row data-nav-opened>Everything you opened<i></i>${svg(ICON.right)}</button>` : '';
/** Everything you opened, by day. */
export const openedMarkup = (entries, {unfolded}) => entries.length
  ? timed(entries, {budget:40, unfolded, row:entry => `<article class="navigator-row" data-nav-key="opened-${esc(entry.board)}-${esc(entry.key)}">${pictureHTML(entry.preview, {title:entry.item.title})}<div class="navigator-text"><a class="navigator-go" href="${esc(entry.url)}" data-nav-row>${esc(entry.item.title)}</a>${line(`on ${entry.from.title}`, [], true)}</div>${seen(new Date(entry.at))}</article>`})
  : '<div class="navigator-none"><p>What you open on a board is listed here.</p></div>';
export const recentMarkup = (entries, {boardId, open, unfolded, places = []}) => entries.length
  ? placesMarkup(places) + timed(entries, {budget:14, unfolded, lead:places.length ? changed : null, row:(entry, label) => recentRow(entry, label, {boardId, open:open.has(entry.board.id)})})
  : '<div class="navigator-none"><p>No boards yet.</p></div>';
export const hereMarkup = (rows, {boardId, unfolded, lit}) => rows.length
  ? timed(rows, {budget:40, unfolded, row:(entry, label) => plainRow(entry, label, {boardId, lit, listing:true})})
  : '<div class="navigator-none"><p>Nothing is on this board yet.</p></div>';
export function resultsMarkup(rows, {boardId, terms, more, listing}) {
  const labels = ageLabels(rows.map(row => row.changed?.at)), named = rows.filter(row => row.match?.name !== false).length;
  return rows.map((row, i) => `${i === named ? `<h3 class="navigator-heading-line">${named ? 'Not in the name, but mentioned here' : 'Not in a name, but mentioned here'}</h3>` : ''}${plainRow(row, labels[i], {boardId, terms, listing})}`).join('')
    + (more ? `<button type="button" class="navigator-fold" data-nav-row data-nav-more>Show ${more} more<i></i>${svg(ICON.right)}</button>` : '');
}
// Months, weekdays and bare numbers are how people type dates, which search does not read yet.
const DATE_WORD = /^(\d+(st|nd|rd|th)?|(jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|june?|july?|aug(ust)?|sept?(ember)?|oct(ober)?|nov(ember)?|dec(ember)?|mon(day)?|tue(s(day)?)?|wed(nesday)?|thu(rs(day)?)?|fri(day)?|sat(urday)?|sun(day)?|today|yesterday))$/;
export function nothingMarkup(query, words = []) {
  const alone = words.filter(({word, count}) => count > 0 && word.length > 2 && !DATE_WORD.test(word));
  return `<div class="navigator-none"><p>Nothing matches “${esc(query)}”.</p>${alone.length ? `<p>Try one word:</p>${alone.map(({word, count}) => `<button type="button" class="tk-btn tk-sm tk-tonal" data-nav-row data-nav-try="${esc(word)}">${esc(word)} · ${count}</button>`).join('')}` : ''}<p><button type="button" class="tk-btn tk-sm tk-tonal" data-nav-row data-nav-clear>Show what changed last</button></p></div><p class="navigator-note">Search reads names, descriptions, places and text drawn on boards. It does not look inside files.</p>`;
}
/** Every board by name, nested, each with the newest change anywhere inside it. */
export function treeMarkup(graph, {rows, truncated}, {expanded, currentId, currentParent}) {
  const current = rows.find(row => row.current && !row.repeated && row.parent === currentParent) || rows.find(row => row.current && !row.repeated) || rows.find(row => row.current);
  const labels = rows.map(row => ageLabels([graph.boards.get(row.id).changed?.at])[0]);
  return `<nav aria-label="All boards"><ul class="navigator-tree">${rows.map((row, i) => {
    const board = graph.boards.get(row.id), here = row === current, open = expanded.has(row.id);
    const lead = row.expandable ? `<button type="button" class="navigator-disc" data-nav-expand="${esc(row.id)}" aria-expanded="${open}" aria-label="${open ? 'Collapse' : 'Expand'} ${esc(board.title)}">${svg(open ? ICON.down : ICON.right)}</button>` : `<span class="navigator-branch" aria-hidden="true">${row.repeated ? svg(ICON.shared) : ''}</span>`;
    return `<li data-nav-key="tree-${esc(row.parent || '')}-${esc(row.id)}" style="--nav-depth:${Math.min(row.depth, 12)}"${here ? ' class="navigator-current"' : ''}>${lead}<a href="${boardURL(row.id, row.parent)}" data-nav-board="${esc(row.id)}" data-nav-row${here ? ' aria-current="page"' : ''} title="${esc(board.title)}${row.repeated ? ' · also listed above' : ''}"><span class="navigator-name">${esc(board.title)}</span>${labels[i] ? `<time data-age-tip="${esc(ageTip(board.changed))}">${esc(labels[i].main)}</time>` : ''}</a></li>`;
  }).join('')}</ul></nav>${rows.length ? '' : '<div class="navigator-none"><p>No boards yet.</p></div>'}${truncated ? '<p class="navigator-note">More boards are available. Search by name to find them.</p>' : ''}`;
}
