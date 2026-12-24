// The top of Home: the last boards you were on, each shown as it will open, and the questions
// waiting on any other board. What you read comes from this browser (read-places.js); boards,
// pictures and questions are read from the project. Nothing here is saved.
import {escape as esc, resourceURL} from './workspace.js';
import {reconcileChildren} from './reconcile.js';
import {coverIcon} from './board-covers.js';
import {timeHTML} from './relative-dates.js';
import {whereYouWere, readBoards, readList, openedURL} from './read-places.js';
import {placeShown, placeCover, fitCovers} from './place-cover.js';

const LINES = 3; // Other boards with questions, at most this many lines.
const boardURL = id => `/boards/${encodeURIComponent(id)}/`;
const asks = n => `${n} ${n === 1 ? 'question' : 'questions'} for you`;
const CHECK = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 8.5 2.6 2.6L12.2 5.4"/></svg>';
export const selectDot = (item, title, selected) => `<button type="button" class="home-select-dot" data-home-select="${esc(item)}" aria-label="${selected ? 'Deselect' : 'Select'} ${esc(title)}" aria-pressed="${selected}">${CHECK}</button>`;
const windowSize = () => ({width:innerWidth, height:innerHeight - (Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--chrome-h')) || 52)});

export class HomePlaces {
  // changed(): something to show has changed; Home draws itself again.
  constructor(client, config, changed) {
    Object.assign(this, {client, config, changed, boards:[], waiting:[], shown:true});
    this.section = document.getElementById('home-places'); this.grid = document.getElementById('place-grid'); this.lines = document.getElementById('home-waiting');
    this.runKey = `tinka/${config.workspaceId}/reveal-run`;
    document.getElementById('home-opened').onclick = () => document.dispatchEvent(new CustomEvent('tinka:navigator-open', {detail:{view:'opened'}}));
    // "8 new since" frames all of them on their board, as a row in the panel does.
    this.grid.addEventListener('click', event => {
      const id = event.target.closest('[data-place-new]')?.dataset.placeNew, place = this.boards.find(entry => entry.id === id);
      if (place?.fresh.length > 1) try { sessionStorage.setItem(this.runKey, JSON.stringify({boardId:id, ids:place.fresh, drawing:null})); } catch {}
    });
    const again = () => { clearTimeout(this.timer); this.timer = setTimeout(changed, 120); };
    const seen = () => JSON.stringify(readList(config.workspaceId).slice(0, 3).map(entry => [entry.id, entry.at]));
    addEventListener('pageshow', event => { if (event.persisted) again(); });
    addEventListener('storage', event => { if (event.key?.startsWith(`tinka/${config.workspaceId}/`) && /\/(place|recent-tinkas)$/.test(event.key)) again(); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden && seen() !== this.seen) again(); });
    addEventListener('resize', () => { clearTimeout(this.sizing); this.sizing = setTimeout(() => this.render(), 200); });
    new MutationObserver(() => void this.askPictures()).observe(document.documentElement, {attributes:true, attributeFilter:['data-appearance']});
    this.seeing = seen;
  }
  /** Read it all again. Whatever cannot be read is simply not there; Home never waits on it for long. */
  async load(titles) {
    this.seen = this.seeing(); const turn = this.turn = (this.turn || 0) + 1;
    const old = new Map(this.boards.map(place => [place.id, place.pictures]));
    const [boards, waiting] = await Promise.all([whereYouWere(this.client, this.config.workspaceId).catch(() => []), this.questions().catch(() => [])]);
    for (const place of boards) place.pictures = old.get(place.id) || {};
    // Boards inside other boards are not on Home, so their names are asked for.
    const inner = await readBoards(this.client, waiting.map(entry => entry.id).filter(id => !titles.has(id)));
    for (const entry of waiting) entry.title = titles.get(entry.id) || inner.get(entry.id)?.title;
    if (turn !== this.turn) return; // A later read is on its way.
    this.boards = boards; this.waiting = waiting.filter(entry => entry.title);
    const asked = this.askPictures();
    await Promise.race([asked, new Promise(resolve => setTimeout(resolve, 400))]);
  }
  // An answer leaves the status as it was unless the thread is addressed to an agent. An agent may also
  // ask by status alone under your words, so what counts is which came later.
  async answered({id, replyCount, lastAuthor}) {
    if (!replyCount || lastAuthor?.kind !== 'human') return false;
    try {
      const {threads:[thread]} = await this.client.get(`/api/feedback?${new URLSearchParams({threadId:id})}`);
      return Date.parse(thread.replies.filter(reply => !reply.deletedAt).at(-1).createdAt) >= Date.parse(thread.statusHistory.at(-1)?.at || thread.createdAt);
    } catch { return false; }
  }
  // Every open thread where an agent asked something and you have not answered, by board, the topmost first.
  async questions() {
    const found = new Map(); let cursor = '';
    for (let page = 0; page < 5; page++) {
      const answer = await this.client.get(`/api/feedback?${new URLSearchParams({status:'question', ...(cursor ? {cursor} : {})})}`);
      const open = await Promise.all((answer.threads || []).map(async thread => !thread.resolved && !await this.answered(thread) && thread));
      for (const thread of open) if (thread) (found.get(thread.boardId) || found.set(thread.boardId, []).get(thread.boardId)).push(thread);
      if (!(cursor = answer.nextCursor)) break;
    }
    const at = thread => thread.anchorPoint || thread.anchor || {};
    return [...found].map(([id, threads]) => ({id, count:threads.length, first:threads.sort((a, b) => (at(a).y || 0) - (at(b).y || 0) || (at(a).x || 0) - (at(b).x || 0))[0].id}));
  }
  /** Once the pictures in the first cards are here, or after a second. */
  pictured() {
    const waits = [...this.grid.querySelectorAll('img')].filter(img => !img.complete).map(img => new Promise(resolve => { img.onload = img.onerror = resolve; }));
    return Promise.race([Promise.all(waits), new Promise(resolve => setTimeout(resolve, 1000))]);
  }
  // Pages have no picture of their own; the server keeps some, and makes what is missing.
  async askPictures(tries = 0) {
    clearTimeout(this.pictureTimer);
    const boards = this.boards, appearance = document.documentElement.dataset.appearance === 'dark' ? 'dark' : 'light';
    const answers = await Promise.all(boards.map(async place => {
      try {
        const response = await fetch(`/api/boards/${encodeURIComponent(place.id)}/pictures`, {method:'POST', headers:{'Content-Type':'application/json', 'X-Tinka-Workspace':this.config.workspaceId}, body:JSON.stringify({appearance})});
        return response.ok ? await response.json() : {};
      } catch { return {}; }
    }));
    if (boards !== this.boards) return;
    boards.forEach((place, i) => { place.pictures = answers[i].pictures || place.pictures; });
    this.render();
    if (tries < 12 && answers.some(answer => answer.supported && answer.pending)) this.pictureTimer = setTimeout(() => this.askPictures(tries + 1), 2500);
  }

  shownBoards() { return this.shown ? this.boards.filter(place => !this.facts?.away.has(place.id)) : []; }
  // facts: {items: Map of board id to its item on Home, titles: of board id to name, away: archived boards, selected: the selected items}
  render(facts = this.facts, shown = this.shown) {
    if (!facts) return;
    this.facts = facts; this.shown = shown;
    if (this.grid.querySelector('.rename-field')) return; // A name is being typed.
    const boards = this.shownBoards(), size = windowSize(), ids = new Set(boards.map(place => place.id));
    this.section.hidden = !boards.length;
    this.grid.dataset.count = boards.length;
    this.draw(this.grid, boards.map((place, i) => this.card(place, {size, large:i === 0 || boards.length === 2})).join(''));
    this.covers = fitCovers(this.grid, this.covers);
    const others = shown ? this.waiting.filter(entry => !ids.has(entry.id)).slice(0, LINES) : [];
    this.lines.hidden = !others.length;
    this.draw(this.lines, others.map(entry => `<a class="place-waiting" data-nav-key="ask-${esc(entry.id)}" href="${boardURL(entry.id)}#comments/${encodeURIComponent(entry.first)}"><span class="place-pill is-asking">${asks(entry.count)}</span><span>on <b>${esc(entry.title)}</b></span><em>Go to the first</em></a>`).join(''));
  }
  draw(el, html) { const template = document.createElement('template'); template.innerHTML = html; reconcileChildren(el, template.content); }
  card(place, {size, large}) {
    const {id, board, note} = place, title = this.facts.titles.get(id) || place.title, item = this.facts.items.get(id), selected = !!item && this.facts.selected.has(item);
    const waits = this.waiting.find(entry => entry.id === id), px = this.grid.clientWidth * (large ? .5 : .25) || 600;
    const at = `${place.place ? `At <b>${esc(place.place)}</b>${large ? '' : '<br>'}` : ''}${timeHTML(new Date(place.at), {prefix:place.place && large ? ', ' : note ? '' : 'Opened '})}`;
    const marks = [waits ? `<a class="place-pill is-asking" href="${boardURL(id)}#comments/${encodeURIComponent(waits.first)}">${asks(waits.count)}</a>` : '',
      place.fresh.length ? `<a class="place-pill" data-place-new="${esc(id)}" href="${boardURL(id)}?reveal=${encodeURIComponent(place.fresh[0])}">${place.fresh.length} new since</a>` : ''].join('');
    const opened = large ? place.opened.slice(0, 3) : [];
    const cover = board.placements ? placeCover(board, {shown:placeShown(board, note, size), size, pictures:place.pictures, px}) : '<div class="place-cover"></div>';
    return `<article class="board-card place-card${large ? ' is-large' : ''}${selected ? ' workspace-home-selected' : ''}" data-home-board="${esc(id)}"${item ? ` data-home-item="${esc(item)}"` : ''}>${item ? selectDot(item, title, selected) : ''}<div class="place-body">${cover}<div class="place-say"><div class="place-name"><h3 title="${esc(title)}"><a class="place-go" href="${boardURL(id)}">${esc(title)}</a></h3><p class="place-at">${at}</p></div><div class="place-marks">${marks}</div>${opened.length ? `<div class="place-opened">${opened.map(thing => this.thing(thing, place)).join('')}</div>` : ''}</div></div></article>`;
  }
  thing(entry, place) {
    const placement = place.board.placements.find(p => `items/${p.id}` === entry.key), picture = place.pictures[placement?.id], {item} = entry;
    const src = picture ? `/pictures/${picture.name}-${picture.widths[0]}.webp` : resourceURL(item.preview?.resource || (item.content?.kind === 'image' ? item.content.resource : null));
    return `<a data-nav-key="open-${esc(entry.key)}" href="${esc(openedURL(entry))}" title="${esc(item.title)}"><span>${coverIcon(item.content?.kind)}${src ? `<img src="${esc(src)}" alt="">` : ''}</span>${esc(item.title)}</a>`;
  }
}
