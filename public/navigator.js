import {whereYouWere, everythingOpened, openedURL, previewOf} from './read-places.js';
import {WorkspaceClient} from './workspace.js';
import {navigationGraph, navigationRows} from './navigator-graph.js';
import {reconcileChildren} from './reconcile.js';
import {everyMinute, installDateTooltip} from './relative-dates.js';
import {PictureFrames} from './navigator-pictures.js';
import {svg, ICON, recentMarkup, openedMarkup, hereMarkup, resultsMarkup, nothingMarkup, treeMarkup} from './navigator-rows.js';
// Left is where: one panel for what changed last, what is on this board, every board, and search.
//   closed  nothing shows
//   peek    opened by resting the pointer on the icon; leaving closes it; it never takes the focus
//   held    someone clicked the icon, clicked search or typed; it stays until Escape, a pick or a click elsewhere
//   docked  the pin: a remembered preference; the board makes room and the panel stays
const DOCK_WIDTH = 400, PAGE = 100, SHOW = 30, HERE_MAX = 500;
const OPEN_MS = 160, LEAVE_MS = 320, AIM_MS = 700, SEARCH_MS = 140;
const isMac = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform || '');
const SHORTCUT = isMac ? '⌘K' : 'Ctrl K', NAME = 'Recent and find';
const narrow = () => globalThis.matchMedia?.('(max-width: 719px)').matches ?? false;
const read = (store, key, fallback) => { try { return JSON.parse(store.getItem(key) || 'null') ?? fallback; } catch { return fallback; } };
const write = (store, key, value) => { try { value == null ? store.removeItem(key) : store.setItem(key, JSON.stringify(value)); } catch {} };
const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const EDITING = 'input,textarea,select,[contenteditable]:not([contenteditable=false])';
// Where typing already belongs to someone: a text field, an editor or a menu.
const TYPING = 'input:not([type=checkbox],[type=radio],[type=range],[type=color],[type=button],[type=submit],[type=file]),textarea,select,[contenteditable]:not([contenteditable=false]),[role=textbox],[role=combobox],[role=menu],[role=menubar],[role=listbox]';
// Asked before any board shortcut: this module loads first, so its window listener runs first.
let current = null;
globalThis.addEventListener?.('keydown', event => { current?.typed(event); }, true);

export class ProjectNavigator {
  // board: what the open board offers the panel, or null on Home:
  //   {reveal(id), revealRun(ids), revealDrawing(id), fit(), dim(ids|null), point(id|null), busy(), selection()}
  constructor(config, {boardId = null, beforeNavigate = async () => {}, board = null} = {}) {
    this.config = config; this.boardId = boardId; this.beforeNavigate = beforeNavigate; this.board = board;
    this.client = new WorkspaceClient(config); this.state = 'closed';
    const prefix = `tinka/${config.workspaceId}`;
    this.storageKey = `${prefix}/navigator`; this.dockKey = `${prefix}/navigator-docked`; this.runKey = `${prefix}/reveal-run`;
    this.docked = read(localStorage, this.dockKey, false) === true;
    this.data = {}; this.expanded = new Set(); this.selected = new Set(); this.token = {}; this.reset();
  }
  get isOpen() { return this.state !== 'closed'; }
  // Recent is always the opening view, with nothing unfolded and nothing typed.
  reset() { this.view = 'recent'; this.filter = 'all'; this.openRuns = new Set(); this.unfolded = new Set(); this.results = null; this.shown = SHOW; }

  mount(anchor) {
    const button = this.button = document.createElement('button');
    button.id = 'project-navigator-toggle'; button.type = 'button'; button.className = 'project-navigator-toggle tk-btn tk-icon';
    button.innerHTML = svg(ICON.sidebar); button.setAttribute('aria-controls', 'project-navigator');
    anchor.before(button); this.bindToggle(button);
    const panel = this.panel = document.createElement('aside');
    panel.id = 'project-navigator'; panel.className = 'project-navigator'; panel.hidden = true; panel.dataset.state = 'closed';
    panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-modal', 'false'); panel.setAttribute('aria-label', NAME);
    panel.innerHTML = `<div class="navigator-head"><label class="navigator-search"><span class="sr-only">Find a board, a thing or words</span>${svg(ICON.search)}<input id="navigator-query" class="tk-field" type="search" maxlength="500" placeholder="Find a board, a thing or words" autocomplete="off" spellcheck="false" aria-controls="navigator-content"><kbd class="tk-kbd" aria-hidden="true">${SHORTCUT}</kbd></label><button type="button" class="tk-btn tk-icon navigator-pin" data-nav-pin aria-pressed="false" aria-label="Keep open" title="Keep open beside the board">${svg(ICON.pin)}</button></div>
      <div class="navigator-views tk-seg" role="group"></div><p class="sr-only navigator-status" role="status"></p>
      <div class="navigator-content" id="navigator-content">${['recent', 'opened', 'here', 'tree', 'find'].map(name => `<div data-nav-list="${name}" hidden></div>`).join('')}</div>`;
    document.body.append(panel); current = this;
    this.query = panel.querySelector('#navigator-query'); this.views = panel.querySelector('.navigator-views');
    this.content = panel.querySelector('.navigator-content'); this.status = panel.querySelector('[role=status]'); this.pin = panel.querySelector('[data-nav-pin]');
    this.lists = Object.fromEntries([...panel.querySelectorAll('[data-nav-list]')].map(el => [el.dataset.navList, el]));
    this.pictures = new PictureFrames(this.content);
    installDateTooltip();
    everyMinute(() => { if (this.isOpen) { this.render(); if (this.dockedNow() && !document.hidden) this.changed(); } });
    this.bindPanel(); this.bindPointer(); this.bindKeys();
    document.addEventListener('tinka:navigator-open', event => {
      if (this.modalOpen()) return;
      if (event.detail?.view) this.show(event.detail.view);
      this.focusSearch();
    });
    document.addEventListener('tinka:selection', event => {
      const {boardId, placementIds} = event.detail || {};
      if (!this.boardId || boardId != null && boardId !== this.boardId) return;
      this.selected = new Set(Array.isArray(placementIds) ? placementIds : []);
      this.syncSelection({scroll:true});
    });
    this.media = globalThis.matchMedia?.('(max-width: 719px)');
    this.media?.addEventListener?.('change', () => this.applyDock());
    addEventListener('pagehide', () => this.keep());
    if (this.docked && !narrow()) { this.restore(); void this.open({focus:false}); }
    else { write(sessionStorage, this.storageKey, null); this.applyDock(); }
    return this;
  }

  // ---- Opening, leaving, holding ----
  bindToggle(button) {
    if (!button || button.tinkaPanel) return;
    button.tinkaPanel = true; button.setAttribute('aria-label', NAME); button.setAttribute('aria-expanded', String(this.isOpen));
    const title = button.title = `${NAME} (${SHORTCUT})`;
    let touch = false;
    button.addEventListener('pointerenter', event => {
      if (event.pointerType === 'touch') return;
      button.removeAttribute('title');
      if (event.buttons || this.quiet || this.isOpen || this.board?.busy?.() || this.modalOpen()) return;
      void this.load('recent').catch(() => {});
      this.openTimer = setTimeout(() => { if (!this.isOpen && !this.board?.busy?.() && !this.modalOpen()) void this.open({peek:true}); }, OPEN_MS);
    });
    button.addEventListener('pointerleave', () => { clearTimeout(this.openTimer); this.quiet = false; button.title = title; });
    button.addEventListener('pointerdown', event => { clearTimeout(this.openTimer); touch = event.pointerType === 'touch'; });
    // A click while it is only showing keeps it; a click on a panel already kept puts it away.
    button.addEventListener('click', () => {
      if (this.state === 'held' || this.isOpen && this.dockedNow()) { this.quiet = true; this.close(); }
      else if (touch) { touch = false; void this.open({focus:false}); }
      else this.focusSearch();
    });
  }
  bindPointer() {
    const leave = zone => {
      if (zone === 'in') { clearTimeout(this.leaveTimer); this.leaveTimer = null; }
      else if (!this.leaveTimer || this.zoneNow !== zone) { clearTimeout(this.leaveTimer); this.leaveTimer = setTimeout(() => { this.leaveTimer = null; if (this.state === 'peek') this.hide(); }, zone === 'aim' ? AIM_MS : LEAVE_MS); }
      this.zoneNow = zone;
    };
    const track = event => {
      if (this.state !== 'peek' || event.pointerType === 'touch') return;
      // A page inside the board swallows the pointer from here on, so its edge counts as leaving.
      const swallowed = event.target.tagName === 'IFRAME' && !this.panel.contains(event.target);
      leave(swallowed ? 'out' : this.zone(event.clientX, event.clientY));
    };
    document.addEventListener('pointermove', track, true); document.addEventListener('pointerover', track, true);
    // Off the window's edge is not leaving: only a pointer already on its way out closes it.
    document.documentElement.addEventListener('pointerleave', () => { if (this.zoneNow !== 'out') { clearTimeout(this.leaveTimer); this.leaveTimer = null; } });
    document.addEventListener('pointerdown', event => {
      clearTimeout(this.openTimer);
      if (!this.isOpen || this.dockedNow() || this.panel.contains(event.target) || this.toggles().some(toggle => toggle.contains(event.target))) return;
      this.hide({restoreFocus:false});
    }, true);
  }
  // Where the pointer may be without closing a peek: the panel, the strip out to the window's
  // edge, and ("aim", with more time) the path from the icon down to the panel.
  zone(x, y) {
    const p = this.panel.getBoundingClientRect(), b = (this.hostButton || this.button).getBoundingClientRect();
    if (x <= p.right + 14 && y >= p.top - 4 || x <= b.right + 6 && y <= p.top) return 'in';
    const along = (y - b.top) / (p.top - b.top);
    return y >= b.top - 4 && y < p.top && x <= b.right + 6 + (p.right - b.right) * Math.max(.25, along) + 14 ? 'aim' : 'out';
  }
  show(view) { this.view = view; this.failure = null; if (this.isOpen) { this.render({top:true}); void this.fill(); } }
  hold() { clearTimeout(this.leaveTimer); this.leaveTimer = null; if (this.state === 'peek') this.setState('held'); }
  setState(state) { this.state = this.panel.dataset.state = state; }
  toggles() { return [this.button, this.hostButton].filter(Boolean); }
  // An open Tinka is a modal page of its own; the panel then lives inside it (see host) and
  // counts only other modal dialogs as blocking.
  modalOpen() { try { return [...document.querySelectorAll('dialog:modal')].some(dialog => !dialog.contains(this.panel)); } catch { return false; } }
  // Move the panel into an open Tinka (container) with its own toggle, or back to the page (null).
  // While hosted it floats rather than docks; a docked panel returns when the Tinka closes.
  host(container, button = null) {
    if (!this.panel || (this.hostEl || null) === (container || null)) return;
    if (container && this.isOpen) { this.keep(); this.hide({restoreFocus:false}); }
    this.hostEl = container || null; this.hostButton = container ? button : null; this.bindToggle(this.hostButton);
    const home = container || document.body;
    try { home.moveBefore(this.panel, null); } catch { home.append(this.panel); }
    this.applyDock();
    if (!container && this.dockedNow() && !this.isOpen) { this.restore(); void this.open({focus:false}); }
  }
  dockedNow() { return this.docked && !narrow() && !this.hostEl; }
  setDocked(value) {
    this.docked = !!value; write(localStorage, this.dockKey, this.docked || null);
    if (this.docked) { if (!this.isOpen) void this.open({focus:false}); else this.setState('held'); }
    else if (this.isOpen) this.setState(this.query.value ? 'held' : 'peek');
    this.applyDock();
  }
  applyDock() {
    if (!this.panel) return;
    const docked = this.isOpen && this.dockedNow(), was = document.body.classList.contains('navigator-docked');
    this.pin.setAttribute('aria-pressed', String(this.docked)); this.pin.title = this.docked ? 'Stop keeping it open' : 'Keep open beside the board';
    this.panel.classList.toggle('is-docked', docked); document.body.classList.toggle('navigator-docked', docked);
    if (docked) document.body.style.setProperty('--navigator-dock-width', `${DOCK_WIDTH}px`); else document.body.style.removeProperty('--navigator-dock-width');
    for (const toggle of this.toggles()) toggle.setAttribute('aria-expanded', String(this.isOpen));
    if (was !== docked) globalThis.dispatchEvent?.(new Event('resize'));
  }
  focusSearch() { if (!this.isOpen) return this.open(); this.hold(); this.query.focus({preventScroll:true}); this.query.select(); }
  async open({focus = true, peek = false} = {}) {
    if (!this.isOpen) {
      this.before = document.activeElement; this.zoneNow = 'in';
      this.setState(peek ? 'peek' : 'held'); this.panel.hidden = false; this.applyDock(); this.pictures.start();
      this.selected = new Set(this.board?.selection?.() || []);
    }
    if (focus && !peek) this.query.focus({preventScroll:true});
    this.render();
    return this.fill();
  }
  // hide() keeps the pin's preference; close() is the explicit choice to put the panel away.
  hide({restoreFocus = true} = {}) {
    if (!this.isOpen) return;
    for (const timer of [this.openTimer, this.leaveTimer, this.searchTimer]) clearTimeout(timer);
    this.leaveTimer = this.searchTimer = null; this.token = {};
    const inside = this.panel.contains(document.activeElement);
    this.setState('closed'); this.panel.hidden = true; this.pictures.stop(); this.query.value = ''; this.reset(); this.board?.dim?.(null); this.board?.point?.(null);
    this.applyDock();
    if (inside && restoreFocus) (this.before?.isConnected && this.before !== document.body && !this.panel.contains(this.before) ? this.before : this.hostButton || this.button).focus({preventScroll:true});
  }
  close() { if (this.dockedNow()) { this.docked = false; write(localStorage, this.dockKey, null); write(sessionStorage, this.storageKey, null); } this.hide(); this.applyDock(); }
  // A docked panel keeps its place from page to page; an undocked one always opens fresh.
  keep() { write(sessionStorage, this.storageKey, this.isOpen && this.dockedNow() ? {view:this.view, query:this.query.value, filter:this.filter, unfolded:[...this.unfolded], runs:[...this.openRuns], scroll:this.content.scrollTop} : null); }
  restore() {
    const saved = read(sessionStorage, this.storageKey, null);
    if (!saved || typeof saved !== 'object') return;
    this.view = ['recent', 'opened', 'tree'].includes(saved.view) || saved.view === 'here' && this.boardId ? saved.view : 'recent';
    this.query.value = typeof saved.query === 'string' ? saved.query : ''; this.filter = ['boards', 'items'].includes(saved.filter) || saved.filter === 'here' && this.boardId ? saved.filter : 'all';
    if (Array.isArray(saved.unfolded)) this.unfolded = new Set(saved.unfolded); if (Array.isArray(saved.runs)) this.openRuns = new Set(saved.runs);
    this.scrollTo = Number(saved.scroll) || 0;
  }

  // ---- Data ----
  async pages(params, max) {
    const key = params.group ? 'entries' : 'results';
    for (let attempt = 0; ; attempt++) {
      try {
        let page = await this.client.get(`/api/search?${new URLSearchParams({view:'list', ...params})}`); const first = page, rows = [...(page[key] || [])];
        while (page.nextCursor && rows.length < max) { page = await this.client.get(`/api/search?${new URLSearchParams({view:'list', ...params, cursor:page.nextCursor})}`); rows.push(...(page[key] || [])); }
        return {...first, [key]:rows};
      } catch (error) { if (error.status !== 409 || attempt > 1) throw error; }
    }
  }
  // Boards kept outside the shared workspace only have a name and their last save.
  async legacy() {
    const {boards = []} = await this.client.get('/api/boards');
    return this.data.legacy = boards.filter(board => board.schemaVersion !== 2).map(board => ({...board, legacy:true, changed:board.updatedAt || board.createdAt ? {at:board.updatedAt || board.createdAt, what:[], basis:'atMost'} : null}));
  }
  load(view) {
    this.loading ||= {};
    return this.loading[view] ||= (async () => {
      try {
        if (view === 'recent') {
          const [list, legacy, places] = await Promise.all([this.pages({group:'board', limit:PAGE}, 2000), this.legacy(), whereYouWere(this.client, this.config.workspaceId, {skip:this.boardId}).catch(() => [])]);
          this.data.places = places;
          const older = legacy.map(board => ({board:{id:board.id, title:board.title, trail:[], drawnCount:0}, changed:board.changed || {}, total:0, rows:[], placementIds:[]}));
          this.data.recent = older.length ? [...(list.entries || []), ...older].sort((a, b) => (Date.parse(b.changed.at) || 0) - (Date.parse(a.changed.at) || 0)) : list.entries || [];
        } else if (view === 'opened') this.data.opened = (await everythingOpened(this.client, this.config.workspaceId)).map(entry => ({...entry, changed:{at:new Date(entry.at).toISOString()}, preview:previewOf(entry.item), url:openedURL(entry)}));
        else if (view === 'here') this.data.here = (await this.pages({kind:'here', boardId:this.boardId, limit:PAGE}, HERE_MAX)).results.filter(row => !(row.type === 'board' && row.id === this.boardId));
        else {
          const [snapshot, legacy] = await Promise.all([this.client.get('/api/workspace?view=graph&covers=0'), this.legacy()]);
          const graph = navigationGraph(snapshot, legacy), name = id => graph.boards.get(id)?.title || '', by = (a, b) => name(a).localeCompare(name(b), undefined, {numeric:true, sensitivity:'base'});
          graph.roots.sort(by); for (const list of graph.children.values()) list.sort(by);
          const from = new URLSearchParams(location.search).get('from');
          this.path = (graph.parents.get(this.boardId) || []).includes(from) ? [...(graph.paths.get(from) || [from]), this.boardId] : graph.paths.get(this.boardId);
          if (!this.data.graph) for (const id of this.path || []) this.expanded.add(id);
          this.data.graph = graph;
        }
      } finally { delete this.loading[view]; }
    })();
  }
  /** Fetch what is showing, then draw it. A slower answer to an older question is dropped. */
  async fill() {
    if (this.query.value.trim()) return this.search();
    const token = this.token = {}, view = this.view;
    try { await this.load(view); this.failure = null; } catch (error) { this.failure = error; }
    if (token === this.token && this.isOpen) this.render();
  }
  // Something changed in the project. Rows never shift under a pointer or the keyboard.
  changed() {
    if (!this.isOpen) return;
    clearTimeout(this.changeTimer);
    this.changeTimer = setTimeout(() => { if (!this.isOpen) return; if (this.inUse()) this.waiting = true; else { this.waiting = false; void this.fill(); } }, 500);
  }
  inUse() { return this.content.matches(':hover') || this.content.contains(document.activeElement); }
  async search({more = false} = {}) {
    clearTimeout(this.searchTimer); this.searchTimer = null;
    const query = this.query.value.trim(), token = this.token = {};
    if (!query) { this.results = null; this.shown = SHOW; this.render(); return this.fill(); }
    this.panel.setAttribute('aria-busy', 'true');
    try {
      if (!this.data.legacy) await this.legacy();
      const ask = kind => this.pages({query, kind, limit:kind === 'here' ? PAGE : SHOW, ...(this.boardId ? {boardId:this.boardId} : {})}, kind === 'here' ? HERE_MAX : this.shown);
      let kind = this.filter, found = await ask(kind);
      if (kind !== 'all' && !found.results.length) { kind = 'all'; if (found.counts?.all) found = await ask(kind); }
      if (token !== this.token || !this.isOpen) return;
      const old = this.data.legacy.filter(board => query.toLowerCase().split(/\s+/).every(word => board.title.toLowerCase().includes(word)))
        .map(board => ({type:'board', id:board.id, title:board.title, legacy:true, changed:board.changed, trail:[], match:{name:true}}));
      const counts = {...found.counts, all:(found.counts?.all || 0) + old.length, boards:(found.counts?.boards || 0) + old.length};
      const rows = [...(['all', 'boards'].includes(kind) ? old : []), ...found.results];
      this.filter = kind; this.failure = null;
      this.results = {query, rows, counts, terms:found.terms || [], words:found.words || [], more:Math.max(0, (counts[kind] || 0) - rows.length)};
    } catch (error) { if (token !== this.token) return; this.failure = error; }
    finally { if (token === this.token) this.panel.removeAttribute('aria-busy'); }
    if (this.isOpen) this.render({top:!more});
  }

  // ---- Drawing ----
  render({top = false} = {}) {
    const finding = !!this.query.value.trim() && !!this.results, name = finding ? 'find' : this.view, list = this.lists[name], moved = this.showing !== name;
    this.showing = name;
    for (const [key, el] of Object.entries(this.lists)) el.hidden = key !== name;
    const options = finding ? [['all', 'All'], ['boards', 'Boards'], ['items', 'Tinkas'], ...(this.boardId ? [['here', 'This board']] : [])] : [['recent', 'Recent'], ...(this.boardId ? [['here', 'This board']] : []), ['tree', 'All boards']];
    this.views.setAttribute('aria-label', finding ? 'Show matches' : 'Show');
    this.draw(this.views, options.map(([key, label]) => finding
      ? `<button type="button" data-nav-filter="${key}" data-nav-key="filter-${key}" aria-pressed="${this.filter === key}"${this.results.counts[key] || key === 'all' ? '' : ' disabled'}>${label}<span>${this.results.counts[key] || 0}</span></button>`
      : `<button type="button" data-nav-view="${key}" data-nav-key="view-${key}" aria-pressed="${this.view === key}">${label}</button>`).join(''));
    const base = {boardId:this.boardId, unfolded:this.unfolded, open:this.openRuns, lit:this.selected};
    let html = null, said = '';
    if (this.failure) { html = '<div class="navigator-none"><p>This list could not be loaded.</p><p><button type="button" class="tk-btn tk-sm tk-tonal" data-nav-row data-nav-retry>Try again</button></p></div>'; said = 'The list could not be loaded.'; }
    else if (finding) { const {rows, terms, more, query, words, counts} = this.results; html = rows.length ? resultsMarkup(rows, {boardId:this.boardId, terms, more, listing:this.filter === 'here'}) : nothingMarkup(query, words); said = `${count(counts[this.filter] || 0, 'match', 'matches')}, last changed first`; }
    else if (name === 'opened' && this.data.opened) { html = openedMarkup(this.data.opened, base); said = `${count(this.data.opened.length, 'thing')} you opened, newest first`; }
    else if (name === 'recent' && this.data.recent) { html = recentMarkup(this.data.recent, {...base, places:this.data.places}); said = `${count(this.data.recent.length, 'board')}, last changed first`; }
    else if (name === 'here' && this.data.here) { html = hereMarkup(this.data.here, base); said = `${this.data.here.length} on this board, last changed first`; }
    else if (name === 'tree' && this.data.graph) { html = treeMarkup(this.data.graph, navigationRows(this.data.graph, this.expanded, this.boardId), {expanded:this.expanded, currentId:this.boardId, currentParent:this.path?.at(-2) ?? null}); said = `${count(this.data.graph.boards.size, 'board')}, by name`; }
    if (html !== null) this.draw(list, html);
    this.pictures.watch();
    if (this.status.textContent !== said) this.status.textContent = said;
    if (html !== null && this.scrollTo != null) { this.content.scrollTop = this.scrollTo; this.scrollTo = null; } else if (top || moved) { this.content.scrollTop = 0; if (name === 'tree') list.querySelector('.navigator-current')?.scrollIntoView({block:'nearest'}); }
    const here = finding && this.filter === 'here' && !this.failure;
    if (here || this.dimmed) this.board?.dim?.(here ? this.results.rows.flatMap(row => [row.id, row.match?.decorationId]).filter(Boolean) : null);
    this.dimmed = here;
  }
  // Keyed, so pictures, focus and the pointer's row stay put while the list changes around them.
  draw(el, html) { const template = document.createElement('template'); template.innerHTML = html; reconcileChildren(el, template.content); }
  // The board's selection lights its rows in This board; the first scrolls into view inside the panel only.
  syncSelection({scroll = false} = {}) {
    if (!this.isOpen || this.showing !== 'here') return;
    let first = null;
    for (const row of this.lists.here.querySelectorAll('[data-nav-point]')) { const on = this.selected.has(row.dataset.navPoint); row.classList.toggle('is-selected', on); if (on) first ||= row; }
    if (!scroll || !first || this.inUse()) return;
    const box = this.content.getBoundingClientRect(), rect = first.getBoundingClientRect();
    if (rect.top < box.top + 28) this.content.scrollTop += rect.top - box.top - 32; else if (rect.bottom > box.bottom) this.content.scrollTop += rect.bottom - box.bottom + 8;
  }

  // ---- Using it ----
  rows() { return [...this.content.querySelectorAll('[data-nav-row]')].filter(el => el.offsetParent !== null); }
  bindPanel() {
    this.pin.onclick = () => this.setDocked(!this.docked);
    // While it is only showing, pressing a button in it leaves the typing focus where it was.
    this.panel.addEventListener('mousedown', event => { if (this.state === 'peek' && event.target.closest('button,a')) event.preventDefault(); });
    this.query.addEventListener('focus', () => this.hold()); this.query.addEventListener('pointerdown', () => this.hold());
    this.query.addEventListener('input', () => {
      this.hold();
      if (!this.results && this.query.value.trim()) this.filter = this.view === 'here' ? 'here' : 'all';
      this.shown = SHOW; this.token = {}; clearTimeout(this.searchTimer);
      if (!this.query.value.trim()) void this.search(); else this.searchTimer = setTimeout(() => this.search(), SEARCH_MS);
    });
    this.views.addEventListener('click', event => {
      const {navView, navFilter} = event.target.closest('button')?.dataset || {};
      if (navView) this.show(navView);
      if (navFilter) { this.filter = navFilter; this.shown = SHOW; void this.search(); }
    });
    this.content.addEventListener('click', event => {
      // The date sits above the row's link for its own hover text; a click there is still the row's.
      if (event.target.closest('.navigator-when')) { event.target.closest('.navigator-row').querySelector('.navigator-go').click(); return; }
      const t = event.target.closest('[data-nav-board],[data-nav-row],[data-nav-expand]'); if (!t) return;
      const d = t.dataset, toggle = (set, id) => { set.has(id) ? set.delete(id) : set.add(id); this.render(); };
      if (t.tagName === 'A') { if (!d.navBoard && t.hash && !this.dockedNow()) this.hide({restoreFocus:false}); if (!d.navBoard || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return; event.preventDefault(); void this.follow(t).catch(error => { this.status.textContent = error.message; }); }
      else if (d.navOpened !== undefined) { this.show('opened'); this.query.focus({preventScroll:true}); }
      else if (d.navOpen) { toggle(this.openRuns, d.navOpen); if (this.openRuns.has(d.navOpen)) this.showRun(d.navOpen); }
      else if (d.navUnfold) { const next = t.previousElementSibling; toggle(this.unfolded, d.navUnfold); if (!t.isConnected && document.activeElement === document.body) (next?.isConnected ? next.nextElementSibling : this.content).querySelector?.('[data-nav-row]')?.focus({preventScroll:true}); }
      else if (d.navExpand) toggle(this.expanded, d.navExpand);
      else if (d.navMore !== undefined) { this.shown += SHOW * 2; void this.search({more:true}); }
      else if (d.navTry) { this.query.value = d.navTry; this.filter = 'all'; void this.search(); this.query.focus({preventScroll:true}); }
      else if (d.navClear !== undefined) { this.query.value = ''; this.view = 'recent'; void this.search(); this.query.focus({preventScroll:true}); }
      else if (d.navRetry !== undefined) void this.fill();
    });
    const point = id => { if (id !== this.pointed) this.board?.point?.(this.pointed = id); };
    this.content.addEventListener('pointerover', event => point(event.target.closest('[data-nav-point]')?.dataset.navPoint || null));
    this.content.addEventListener('pointerleave', () => { point(null); if (this.waiting) this.changed(); });
  }
  // Typing over a peek, with nothing else to type into, searches from the first character, and
  // no key acts on the board underneath. Space first does nothing; chords keep their meaning.
  // Also called for keys pressed in an opened Tinka's own pages, which keep all but text.
  typed(event, {frame = false} = {}) {
    if (this.state !== 'peek' || event.metaKey || event.ctrlKey || event.altKey) return false;
    const target = frame ? event.target : document.activeElement, inside = this.panel.contains(target);
    if (target?.closest?.(TYPING) || this.modalOpen() || this.board?.busy?.()) return false;
    const composing = event.isComposing || event.keyCode === 229 || event.key === 'Dead', text = composing || [...event.key || ''].length === 1;
    if (!text || event.key === ' ') {
      if (frame || inside || !(event.key === ' ' || /^(Arrow.+|Delete|Backspace|Enter)$/.test(event.key)) || this.toggles().includes(target) && event.key === 'Enter') return false;
      event.preventDefault(); event.stopImmediatePropagation(); return true;
    }
    event.stopImmediatePropagation();
    if (event.repeat) { event.preventDefault(); return true; }
    if (event.key === '/') { event.preventDefault(); this.focusSearch(); return true; }
    this.hold(); this.query.focus({preventScroll:true}); this.query.setSelectionRange(this.query.value.length, this.query.value.length);
    // The browser types this character into the field just focused; from another page it cannot.
    if (frame && !composing) { event.preventDefault(); this.query.setRangeText(event.key, this.query.value.length, this.query.value.length, 'end'); this.query.dispatchEvent(new Event('input', {bubbles:true})); }
    return true;
  }
  // A run opened low in the list scrolls just enough to be seen, never past its own row.
  showRun(id) {
    const row = this.lists.recent.querySelector(`[data-nav-key="recent-${CSS.escape(id)}"]`), run = row?.querySelector('.navigator-run');
    if (!run) return;
    const box = this.content.getBoundingClientRect(), below = run.getBoundingClientRect().bottom + 8 - box.bottom, above = row.getBoundingClientRect().top - box.top - 32;
    if (below > 0 && above > 0) this.content.scrollTop += Math.min(below, above);
  }
  async back() {
    if (!this.data.places || this.loading?.recent) await this.fill();
    if (this.isOpen && this.view === 'recent' && !this.query.value.trim()) this.lists.recent.querySelector('[data-nav-place]')?.click();
  }
  bindKeys() {
    this.query.addEventListener('keydown', event => {
      if (event.key === 'ArrowDown') { const first = this.rows()[0]; if (first) { event.preventDefault(); first.focus(); } }
      else if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault(); const query = this.query.value.trim(), first = () => this.lists.find.querySelector('a[data-nav-row]')?.click();
        // With nothing typed, Enter is the board you were on before this one.
        if (!query) { if (this.view === 'recent') void this.back(); return; }
        if (this.results?.query === query && !this.searchTimer) first(); else this.search().then(() => { if (this.isOpen && this.results?.query === query) first(); });
      }
    });
    this.content.addEventListener('keydown', event => {
      const row = event.target.closest('[data-nav-row]'); if (!row) return;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        const rows = this.rows(), index = rows.indexOf(row), next = event.key === 'ArrowDown' ? rows[index + 1] : index > 0 ? rows[index - 1] : this.query;
        event.preventDefault(); next?.focus({preventScroll:true}); if (next !== this.query) next?.scrollIntoView?.({block:'nearest'});
      } else if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
        const branch = row.matches('[data-nav-open]') ? row : row.closest('li')?.querySelector('[data-nav-expand]');
        if (branch && (branch.getAttribute('aria-expanded') === 'true') === (event.key === 'ArrowLeft')) { event.preventDefault(); branch.click(); }
      }
    });
    document.addEventListener('keydown', event => {
      const active = document.activeElement, inside = this.panel.contains(active);
      if (event.key === 'Escape' && this.isOpen && !event.isComposing) {
        if (!inside && (this.dockedNow() || this.modalOpen())) return;
        event.preventDefault(); event.stopImmediatePropagation();
        if (this.query.value) { this.query.value = ''; void this.search(); this.query.focus({preventScroll:true}); }
        else if (this.dockedNow()) this.button.focus({preventScroll:true}); else this.hide();
      } else if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key?.toLowerCase() === 'k') {
        if (active && !inside && active.closest?.(EDITING) || this.modalOpen()) return;
        event.preventDefault(); event.stopImmediatePropagation(); this.focusSearch();
      }
    }, true);
  }
  // A Tinka is shown on its board; a board opens, framing whatever changed there last.
  async follow(link) {
    const {navBoard:target, navRun, navPlacement, navDrawing} = link.dataset;
    const ids = navRun ? this.data.recent?.find(entry => entry.board.id === navRun)?.placementIds || [] : navPlacement ? [navPlacement] : [];
    await this.beforeNavigate();
    if (target === this.boardId && this.board) {
      if (!this.dockedNow()) this.hide({restoreFocus:false});
      if (navDrawing) return this.board.revealDrawing(navDrawing);
      return ids.length > 1 ? this.board.revealRun(ids) : ids.length ? this.board.reveal(ids[0]) : this.board.fit();
    }
    write(sessionStorage, this.runKey, ids.length > 1 || navDrawing ? {boardId:target, ids, drawing:navDrawing || null} : null);
    this.keep(); if (!this.dockedNow()) this.hide({restoreFocus:false});
    location.assign(link.href);
  }
  /** What a row asked this newly opened board to show; read once. */
  arrival() { const run = read(sessionStorage, this.runKey, null); write(sessionStorage, this.runKey, null); return run?.boardId === this.boardId ? run : null; }
}
