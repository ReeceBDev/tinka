// What a board's canvas draws. One place decides whether a card or a drawing is drawn
// (`draws`); everything it costs follows from that answer:
//   - one outside the view keeps its place and stays findable, but is not rendered;
//   - a page Tinka shows a real picture of itself while it is small on screen, and is
//     the live page once it is large enough to matter and the view rests;
//   - an image is loaded near the size it is shown.
// `is-away` only lets the browser skip what is off screen (content-visibility:auto), so
// geometry that is out of date for a moment can never leave a hole on screen.
// Pictures come from this Tinka's own server (lib/pictures.mjs). A page without one is
// live, as before, so nothing is ever a placeholder. A page card keeps its running page or
// its loaded picture: only `stop` takes the page away, and only once the picture is there;
// only `retire` takes a loaded picture away, and only once the page shows. The exception is a
// picture that cannot be loaded at all: such a card is empty until its page starts, and pages
// start a few at a time.
// `pictures` only ever holds pictures of what the cards show now. They come in through `load`
// and what a card shows changes through `show`; both keep every other one out.
const MARGIN = .35;         // how far past the view cards are kept drawn, as a share of it
const REST = 160;           // ms without a move before pages start or stop
const LIVE = 300, KEEP = 250; // screen px wide: a page goes live at LIVE (a small card at 100%) and stays live down to KEEP
const MAX_LIVE = 12;        // live pages at once, nearest the middle first
const HEAVY_PAGES = 8, HEAVY_IMAGES = 40; // smaller boards never ask for pictures

export const pictureURL = (picture, width) => `/pictures/${picture.name}-${width}.webp`;
// The smallest copy that still looks sharp at `px` device pixels wide; 0 means the original.
// An image that moves is still while small and moves from the width a page goes live at.
export const pictureWidth = (picture, px, width = 0) => picture.moving && width >= LIVE ? 0 : picture.widths.find(width => px <= width * 1.25) || (picture.kind === 'page' ? picture.widths.at(-1) : 0);
export const overlaps = (card, area) => card.x < area.right && card.x + card.width > area.left && card.y < area.bottom && card.y + card.height > area.top;
export function areaOf(view, margin = 0) {
  const width = view.width / view.zoom, height = view.height / view.zoom, left = -view.x / view.zoom, top = -view.y / view.zoom;
  return { left: left - width * margin, top: top - height * margin, right: left + width * (1 + margin), bottom: top + height * (1 + margin) };
}
const fromMiddle = view => {
  const middle = areaOf(view), cx = (middle.left + middle.right) / 2, cy = (middle.top + middle.bottom) / 2;
  const away = card => Math.hypot(card.x + card.width / 2 - cx, card.y + card.height / 2 - cy);
  return (a, b) => away(a) - away(b);
};
// Which pages run: large enough on screen, nearest the middle, never more than MAX_LIVE.
export function choosePages(cards, view) {
  const near = areaOf(view, .1), far = areaOf(view, 1);
  return new Set(cards.filter(card => card.width * view.zoom >= (card.live ? KEEP : LIVE) && overlaps(card, card.live ? far : near)).sort(fromMiddle(view)).slice(0, MAX_LIVE));
}
// Pages whose picture no longer holds go live at any size, but only in view and a few at a
// time: `busy` counts the pictured pages that already run. One without even an old picture first.
export function chooseReturning(cards, view, busy = 0) {
  const near = areaOf(view, .1), order = fromMiddle(view);
  return cards.filter(card => !card.live && overlaps(card, near)).sort((a, b) => !!b.empty - !!a.empty || order(a, b)).slice(0, Math.max(1, MAX_LIVE - busy));
}
// A person is using the page in this frame: it has the keyboard, or plays something they can hear.
function inUse(frame) {
  if (!frame.inert || document.activeElement === frame) return true;
  const plays = doc => [...doc.querySelectorAll('video,audio')].some(media => !media.paused && !media.muted && media.volume > 0) || [...doc.querySelectorAll('iframe')].some(inner => { try { return !!inner.contentDocument && plays(inner.contentDocument); } catch { return false; } });
  try { return !!frame.contentDocument && plays(frame.contentDocument); } catch { return true; }
}

// The saved place, from the inline style. A line can bend outside its own box, so it gets room around it.
function placeOf(el, drawing = false) {
  const [x, y, width, height] = ['left', 'top', 'width', 'height'].map(name => Number.parseFloat(el.style[name]));
  const room = drawing && el.classList.contains('decoration-line') ? Math.max(width, height) / 4 : 0;
  return { x: x - room, y: y - room, width: width + 2 * room, height: height + 2 * room };
}

export class DrawnCards {
  // ask({appearance}) resolves to the server's answer; pinned(id) keeps a card drawn (selected,
  // moving, being edited); folded(id) says its place is closed, so it is not drawn at all.
  constructor({ world, ask, pinned = () => false, folded = () => false }) {
    Object.assign(this, { world, ask, pinned, folded, pictures: {}, showing: new Map(), cards: [], drawings: [], byId: new Map(), active: false, view: null, timer: 0, turn: 0, heard: 0, askAt: Infinity, failures: 0 });
    this.dark = matchMedia('(prefers-color-scheme: dark)');
    this.dark.addEventListener('change', () => this.request(0));
    // A picture that did not load: the original image, or the page, takes its place.
    world.addEventListener('error', event => {
      const img = event.target, id = img.closest?.('[data-placement]')?.dataset.placement, card = this.byId.get(id);
      if (!card || !(img.getAttribute?.('src') || '').startsWith('/pictures/')) return;
      card.next = null; card.shown = undefined;
      if (img.classList.contains('workspace-page-picture')) { img.removeAttribute('src'); this.pictures[id] = { kind: 'page', ...this.pictures[id], gone: true }; this.later(); }
      else { delete this.pictures[id]; img.src = img.dataset.full; }
      this.pending ||= 1; this.request();
    }, true);
    document.addEventListener('visibilitychange', () => { if (!document.hidden && this.pending) this.request(0); });
  }
  // The one decision. 'drawn', 'away' (outside the view) or 'folded'.
  draws(card, area) {
    if (this.folded(card.id)) return 'folded';
    // Without a saved size (a sticker) there is nothing to judge by.
    return !(card.width > 0) || overlaps(card, area) || this.pinned(card.id) || card.el.contains(document.activeElement) ? 'drawn' : 'away';
  }
  // ---- Markup, for WorkspaceBoard.build. A picture of another file version is no picture of this card.
  of(id, kind, version = '') { const picture = this.active && this.pictures[id]; return picture?.kind === kind && (picture.version || '') === version ? picture : null; }
  // A build says what a card shows: `source` is the whole of it, `version` what the server names
  // its picture by (a page's file version, an image's address).
  show(id, source, version = '') {
    const before = this.showing.get(id), picture = this.pictures[id];
    this.showing.set(id, { source, version });
    if (before && before.source !== source || picture && (picture.version || '') !== version) this.forget(id);
  }
  // The card now shows something else, so its picture is no longer its look.
  forget(id) { delete this.pictures[id]; const card = this.byId.get(id); if (card) card.shown = undefined; }
  page(id, version) { const picture = this.of(id, 'page', version), card = this.byId.get(id); return picture && { src: pictureURL(picture, card?.shown || picture.widths[0]), live: !!card?.live }; }
  image(id, full, version) { const picture = this.of(id, 'image', version), shown = this.byId.get(id)?.shown; return picture && shown !== 0 ? pictureURL(picture, shown || picture.widths[0]) : full; }
  // ---- After each build: read the saved geometry once, so moving never measures the page.
  collect() {
    const before = this.byId;
    this.cards = this.active ? [...this.world.querySelectorAll('.workspace-card[data-placement]')].map(el => {
      const id = el.dataset.placement;
      return { id, el, ...placeOf(el), shown: before.get(id)?.shown, live: !!el.querySelector('.workspace-live-preview iframe'), state: null };
    }) : [];
    this.drawings = this.active ? [...this.world.querySelectorAll('.workspace-decoration[data-decoration]')].map(el => ({ id: el.dataset.decoration, el, drawing: true, ...placeOf(el, true), state: null })) : [];
    this.byId = new Map(this.cards.map(card => [card.id, card]));
    if (!this.active) { for (const el of this.world.querySelectorAll('.is-away,.is-folded')) el.classList.remove('is-away', 'is-folded'); return; }
    if (this.view) { this.cull(); this.later(); }
  }
  moved(view) {
    this.view = view;
    if (!this.active) return;
    this.cull(); this.later();
  }
  later() { clearTimeout(this.timer); this.timer = setTimeout(() => this.rest(), REST); }
  cull() {
    const area = areaOf(this.view, MARGIN);
    for (const card of this.cards) if (this.settle(card, area)) this.fitPicture(card);
    for (const drawing of this.drawings) this.settle(drawing, area);
  }
  settle(thing, area) {
    const state = this.draws(thing, area);
    if (state === thing.state) return false;
    thing.state = state;
    thing.el.classList.toggle('is-away', state === 'away');
    thing.el.classList.toggle('is-folded', state === 'folded');
    return true;
  }
  // Give a card the picture for its size on screen; a card out of view keeps only the small one.
  fitPicture(card) {
    const picture = this.pictures[card.id];
    if (!picture || picture.gone) return;
    const size = card.width * this.view.zoom, width = card.state === 'drawn' ? pictureWidth(picture, size * (devicePixelRatio || 1), size) : picture.widths[0];
    const img = card.el.querySelector(picture.kind === 'page' ? '.workspace-page-picture' : '.workspace-card-preview > img');
    if (!img) return;
    const src = picture.kind === 'image' && !width ? img.dataset.full : pictureURL(picture, width || picture.widths[0]);
    card.shown = width;
    this.put(card, img, src);
  }
  put(card, img, src) {
    if (img.getAttribute('src') === src) { card.next = null; return; }
    if (card.next === src) return;
    card.next = src;
    // The new picture is decoded in an element of its own and takes the old one's place, so a card is never without one.
    const source = img.dataset.previewSource, ready = new Image(), done = () => {
      if (card.next !== src) return;
      card.next = null;
      if (img.dataset.previewSource !== source) return; // it shows something else by now
      for (const { name, value } of img.attributes) if (name !== 'src' && name !== 'loading') ready.setAttribute(name, value);
      img.replaceWith(ready);
    };
    ready.referrerPolicy = 'no-referrer'; ready.src = src;
    ready.decode().then(done, () => { if (src === img.dataset.full) done(); else if (card.next === src) card.next = null; });
  }
  rest() {
    if (!this.active || !this.view) return;
    for (const thing of [...this.cards, ...this.drawings]) Object.assign(thing, placeOf(thing.el, thing.drawing));
    this.cull();
    for (const card of this.cards) { this.dress(card); if (card.state === 'drawn') this.fitPicture(card); }
    const pictured = this.cards.filter(card => this.pictures[card.id]?.kind === 'page' && card.el.querySelector('.workspace-page-picture'));
    const gone = pictured.filter(card => this.pictures[card.id].gone), run = choosePages(pictured.filter(card => card.state === 'drawn'), this.view);
    for (const card of pictured) {
      if (run.has(card)) this.start(card);
      else if (card.live && !this.pictures[card.id].gone) this.stop(card);
    }
    for (const card of gone) card.empty = !this.loaded(card);
    for (const card of chooseReturning(gone.filter(card => card.state === 'drawn'), this.view, pictured.filter(card => card.live).length)) this.start(card);
    for (const card of gone) this.retire(card);
  }
  loaded(card) { const img = card.el.querySelector('.workspace-page-picture'); return !!img?.complete && img.naturalWidth > 0; }
  // A running page gets the picture that arrived for it, ready for when it stops.
  dress(card) {
    const picture = this.pictures[card.id], host = picture?.kind === 'page' && !picture.gone && card.el.querySelector('.workspace-live-preview'), frame = host && host.querySelector('iframe');
    if (!frame || host.querySelector('.workspace-page-picture')) return;
    const img = document.createElement('img');
    img.className = 'workspace-page-picture'; img.alt = frame.title; img.decoding = 'sync';
    Object.assign(img.dataset, { page: frame.getAttribute('src'), previewSource: frame.dataset.previewSource, title: frame.title });
    img.src = pictureURL(picture, picture.widths[0]); host.prepend(img); card.live = true;
    img.decode().catch(() => {}).then(() => this.later());
  }
  // A picture that no longer holds goes once the page itself shows.
  retire(card) {
    const frame = card.el.querySelector('.workspace-live-preview iframe'), img = card.el.querySelector('.workspace-page-picture');
    if (!frame || !this.pictures[card.id]?.gone) return;
    if (frame.classList.contains('is-arriving')) { if (this.loaded(card)) return; frame.classList.remove('is-arriving'); }
    img?.remove(); delete this.pictures[card.id];
  }
  // The page loads over its own picture and shows once it has drawn.
  start(card) {
    if (card.live) return;
    const img = card.el.querySelector('.workspace-page-picture');
    if (!img?.dataset.page) return;
    const frame = document.createElement('iframe');
    frame.dataset.previewSource = img.dataset.previewSource; frame.title = img.dataset.title; frame.tabIndex = -1; frame.inert = true; frame.className = this.loaded(card) ? 'is-arriving' : '';
    frame.src = img.dataset.page;
    img.after(frame); card.live = true;
    const until = performance.now() + 8000;
    const drawn = () => { try { const doc = frame.contentDocument, inner = doc?.querySelector('iframe'); return !!doc && doc.URL !== 'about:blank' && doc.readyState === 'complete' && (inner ? !!inner.contentDocument && inner.contentDocument.URL !== 'about:blank' && inner.contentDocument.readyState === 'complete' : !/Loading item/.test(doc.body.textContent)); } catch { return true; } };
    const reveal = () => { if (!frame.isConnected) return; if (!drawn() && performance.now() < until) return void setTimeout(reveal, 80); setTimeout(() => { frame.classList.remove('is-arriving'); if (Object.values(this.pictures).some(picture => picture.gone)) this.later(); }, 120); };
    setTimeout(reveal, 80);
  }
  stop(card) {
    const frame = card.el.querySelector('.workspace-live-preview iframe');
    if (!frame || !this.loaded(card) || inUse(frame)) return;
    frame.remove(); card.live = false;
  }
  // The file behind a pictured page changed: the page itself is reloaded by the board, its picture follows.
  changed(el, url) { const img = el?.querySelector('.workspace-page-picture'); if (img) img.dataset.page = url; }
  // ---- Pictures
  // Only a large board asks.
  heavy() {
    const pages = this.world.querySelectorAll('.workspace-live-preview:not(.workspace-document-excerpt-preview)').length, images = this.world.querySelectorAll('.workspace-card-preview > img').length;
    return pages >= HEAVY_PAGES || images >= HEAVY_IMAGES;
  }
  // Ask in `delay` ms, or sooner if that is already planned.
  request(delay = 400) {
    const at = performance.now() + delay;
    if (this.askAt <= at) return;
    clearTimeout(this.asking); this.askAt = at;
    this.asking = setTimeout(async () => {
      this.askAt = Infinity;
      if (!this.active || !this.heavy()) return;
      if (document.hidden) { this.pending ||= 1; return; }
      const answer = await this.load().catch(() => null);
      if (answer) { this.failures = 0; if (answer.pending) this.request(Math.max(1500, answer.again || 0)); }
      // No answer changes nothing; ask again, more and more slowly.
      else if (answer === null && this.pending) this.request(Math.min(60000, 5000 * 2 ** this.failures++));
    }, delay);
  }
  // Before the first build there are no cards to count, so count the board's items.
  async first(board) {
    const kinds = board.placements.map(p => board.items[p.itemId]?.content?.kind);
    if (kinds.filter(kind => kind === 'html').length >= HEAVY_PAGES || kinds.filter(kind => kind === 'image').length >= HEAVY_IMAGES) await this.load({ quick: true }).catch(() => {});
  }
  // quick: the last answer this Tinka gave, at once; the request after the build brings it up to date.
  async load({ quick = false } = {}) {
    const asked = new Map(this.showing), turn = ++this.turn, answer = await this.ask({ appearance: this.dark.matches ? 'dark' : 'light', ...(quick ? { quick } : {}) });
    // Only a later answer outdates this one; a later question does not, or a board that keeps changing would never get pictures.
    if (turn < this.heard) return undefined;
    this.heard = turn;
    const before = JSON.stringify(this.pictures), next = { ...answer.pictures };
    // What it says about a card that shows something else by now is passed over, the rest is kept.
    const passed = id => { const now = this.showing.get(id), then = asked.get(id); return !!now && (!!then && then.source !== now.source || !!next[id] && (next[id].version || '') !== now.version); };
    for (const id of new Set([...Object.keys(next), ...Object.keys(this.pictures)])) if (passed(id)) { if (this.pictures[id]) next[id] = this.pictures[id]; else delete next[id]; }
    for (const [id, old] of Object.entries(this.pictures)) {
      if (next[id] || !this.byId.has(id)) continue;
      const due = answer.waiting?.[id];
      // The last picture stays while the next one is made; without one to come, the page takes over.
      if (due !== undefined) { if (due === (old.version || '')) next[id] = old; }
      else if (old.kind === 'page') next[id] = { ...old, gone: true };
    }
    this.pictures = next; this.pending = answer.pending || 0;
    // Also for an answer that comes after the board was built without it.
    if (this.cards.length && JSON.stringify(next) !== before) this.adopt();
    return { pending: this.pending, again: answer.again };
  }
  // Pictures that arrived go onto the cards in place: a redraw would close whatever menu is open.
  adopt() {
    if (!this.active || !this.view) return;
    for (const card of this.cards) {
      this.dress(card);
      const image = card.el.querySelector('.workspace-card-preview > img:not(.workspace-page-picture)');
      if (image && this.pictures[card.id]?.kind !== 'image' && image.getAttribute('src').startsWith('/pictures/')) { card.shown = undefined; this.put(card, image, image.dataset.full); }
      if (card.state) this.fitPicture(card);
    }
    this.later();
  }
}
