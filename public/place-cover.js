// A small copy of a board, drawn from its own facts at the place it will open: what you see
// is what you get when you press it. Texts, areas, notes and arrows come from the drawing code
// boards use; pages and images are their stored pictures. Nothing in it runs or can be pressed.
import {escape as esc, resourceURL, remoteURL} from './workspace.js';
import {coverIcon} from './board-covers.js';
import {boardColorVariables, paperVariables} from './theme-colors.js';
import {decorationMarkup} from './whiteboard.js';
import {stackRank} from './stacking.js';
import {pictureURL, pictureWidth} from './drawn-cards.js';
import {thingsOf} from './read-places.js';
import {middleOf, viewOf} from './kept-place.js';

const CUSHION = 70; // The room a board keeps around its content.
/** The part of a board its window would show: {x, y} the middle, zoom. note null: the board's start. */
export function placeShown(board, note, size) {
  const things = thingsOf(board);
  if (note && !note.rest && viewOf(note, {origin:{x:0, y:0}, size, things})) return {...middleOf(note, things), zoom:note.zoom};
  if (!things.length) return {x:0, y:0, zoom:1};
  const zoom = note?.rest && note.zoom || 1, left = Math.min(...things.map(box => box.x)) - CUSHION, top = Math.min(...things.map(box => box.y)) - CUSHION;
  const right = Math.max(...things.map(box => box.x + box.width)) + CUSHION, width = size.width / zoom;
  return {x:right - left <= width ? (left + right) / 2 : left + width / 2, y:top + size.height / zoom / 2, zoom};
}

const words = text => esc(String(text).slice(0, 700));
function tileMarkup(p, board, picture, px) {
  const item = board.items[p.itemId], content = item.content || {}, type = item.childBoardId && !item.content ? 'board' : content.kind;
  const inside = type === 'board' && board.boardCovers?.[item.childBoardId]?.tiles?.find(tile => tile.kind === 'image');
  const saved = item.preview?.resource || (type === 'image' ? content.resource : null) || inside?.resource;
  const src = picture && pictureWidth(picture, px) ? pictureURL(picture, pictureWidth(picture, px))
    : saved ? resourceURL(saved) : type === 'image' ? remoteURL(content.url) : '';
  const text = !src && (content.text || item.preview?.text);
  const media = `${coverIcon(type || 'idea')}${src ? `<img src="${esc(src)}" alt="" decoding="async" referrerpolicy="no-referrer">` : text ? `<span class="place-words">${words(text)}</span>` : ''}`;
  return `<div class="place-tile" style="left:${p.x}px;top:${p.y}px;width:${p.width}px;height:${p.height}px;z-index:${stackRank(board, 'placement', p.id)};${paperVariables(p.presentation?.paper)}"><b>${esc(item.title)}</b><span class="place-media">${media}</span></div>`;
}
/** shown: from placeShown. size: the window it opens in. pictures: this board's stored pictures. px: the cover's width. */
export function placeCover(board, {shown, size, pictures = {}, px = 600}) {
  const width = size.width / shown.zoom, height = size.height / shown.zoom * 1.2;
  const area = {left:shown.x - width / 2, top:shown.y - height / 2, right:shown.x + width / 2, bottom:shown.y + height / 2};
  const seen = new Set(thingsOf(board).filter(box => box.x < area.right && box.x + box.width > area.left && box.y < area.bottom && box.y + box.height > area.top).map(box => box.id));
  const scale = px * (globalThis.devicePixelRatio || 1) / width;
  const drawn = (board.decorations || []).filter(d => seen.has(d.id)).map(d => decorationMarkup(d, board, {x:0, y:0}));
  const tiles = (board.placements || []).filter(p => seen.has(p.id)).map(p => tileMarkup(p, board, pictures[p.id], p.width * scale));
  const colors = Object.entries(boardColorVariables(board.background?.color)).map(([key, value]) => `${key}:${value};`).join('');
  return `<div class="place-cover" data-place-width="${width}" style="${colors}" aria-hidden="true" inert><div class="place-plane workspace-board" style="--x:${-shown.x}px;--y:${-shown.y}px">${drawn.join('')}${tiles.join('')}</div></div>`;
}
/** Keep every cover's copy as large as its frame. */
export function fitCovers(root, previous) {
  previous?.disconnect();
  const observer = new ResizeObserver(entries => { for (const {target} of entries) fit(target); });
  const fit = cover => cover.style.setProperty('--s', cover.clientWidth / Number(cover.dataset.placeWidth));
  for (const cover of root.querySelectorAll('.place-cover')) { fit(cover); observer.observe(cover); }
  return observer;
}
