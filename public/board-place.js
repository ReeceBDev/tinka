// Keeps this board's place while a person uses it, brings it back on the next visit, and says
// so in one line when something is new or it has been a while. What is kept, and what counts
// as new or as reading: kept-place.js. Nothing here may stop a board from opening.
import {placeKey, readPlace, writePlace, placeOf, viewOf, newSince, worthSaying, Reading} from './kept-place.js';
import {relDate, inline} from './relative-dates.js';

const SAVE_MS = 400;      // Saved once the view rests this long, and on leaving.
const ARRIVE_MS = 10e3;   // After returning to the tab, what live updates bring in this time still counts as waiting.
const store = name => { try { return window[name]; } catch { return null; } };
const words = {fresh:n => `${n} new since`, start:'Start of the board', back:'Back to where you were'};

export class BoardPlace {
  // hooks: size(), things(), origin(), view() null in Grid, grid() null on Canvas, open(), board(),
  // go(view, rest, glide), goGrid(grid), start(), openTinka(open), reveal(ids)
  constructor(workspaceId, boardId, hooks, {line, viewport}) {
    this.key = placeKey(workspaceId, boardId); this.hooks = hooks; this.line = line;
    this.reading = new Reading(); this.touched = 0; this.saved = 0; this.held = false; this.ready = false; this.back = null;
    const passive = {capture:true, passive:true};
    for (const type of ['pointerdown', 'pointermove', 'wheel', 'keydown']) addEventListener(type, () => this.used(), passive);
    // The line is about where you came back to, so it goes with your first move.
    for (const type of ['pointerdown', 'wheel', 'keydown']) viewport.addEventListener(type, () => { this.arriving = 0; if (!this.back) this.hush(); }, passive);
    viewport.addEventListener('scroll', () => { if (this.touched) this.later(); }, passive);
    addEventListener('pagehide', () => this.save(true));
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') this.save(true); else this.returned(); });
    line.addEventListener('click', event => this.press(event.target.closest('[data-place]')?.dataset.place));
  }
  note(name = 'localStorage') { return readPlace(store(name), this.key); }
  capture() {
    const {hooks} = this, view = hooks.view(), open = hooks.open();
    return {...(view ? placeOf({view, rest:view.rest, origin:hooks.origin(), size:hooks.size(), things:hooks.things()}) : {grid:hooks.grid()}), ...(open ? {open} : {})};
  }

  // ---- Keeping it ----
  used(now = Date.now()) {
    if (!this.ready || document.visibilityState === 'hidden') return;
    this.touched = now; this.reading.used(now); this.later();
  }
  // Opening, writing or answering something is reading, however short.
  did() { if (!this.ready) return; this.reading.did(); this.touched = Date.now(); this.later(); }
  later() { clearTimeout(this.timer); this.timer = setTimeout(() => this.save(), SAVE_MS); }
  save(leaving = false) {
    clearTimeout(this.timer);
    if (!this.ready) return;
    try {
      const mine = this.touched > this.saved && !(this.held && !this.reading.real);
      if (!mine && !leaving) return;
      const now = this.capture(), before = this.note() || {};
      // This tab's own reload and browser Back return to this tab's view.
      writePlace(store('sessionStorage'), this.key, {at:this.touched || Date.now(), ...now});
      if (!mine) return;
      this.held = false; this.saved = this.touched;
      const {open, ...kept} = before;
      if ('zoom' in now) for (const part of ['near', 'rest']) delete kept[part];
      writePlace(store('localStorage'), this.key, {...kept, at:this.touched, ...(this.reading.real ? {read:this.touched} : {}), ...now});
    } catch {}
  }

  // ---- Bringing it back ----
  /** link: the address names one thing, which wins. targets: the ids it names. landing: coming up from a board
   *  inside this one, which ends on that board's tile, so nothing opens over it. */
  restore({link = false, landing = false} = {}) {
    try {
      const type = performance.getEntriesByType('navigation')[0]?.type, own = ['reload', 'back_forward'].includes(type) && this.note('sessionStorage');
      const last = this.note(); this.visit = {last, own:!!own, link};
      if (own) this.show(own); else if (last && !link) this.show(last, {open:!landing}); else this.held = !!last;
    } catch {}
  }
  /** Once the board stands where it should. */
  settled(targets = []) {
    this.ready = true;
    const {last, own, link} = this.visit || {};
    if (!last || own) return;
    if (!link) return this.say(last);
    const there = targets.some(id => id === last.near?.id && !last.open || last.open?.key.replace(/^items\//, '') === id);
    // A link to where you already were is no other place.
    if (there) this.held = false; else this.offerBack(last);
  }
  show(note, {open = false, glide = false} = {}) {
    const {hooks} = this;
    if (!hooks.view()) { if (note.grid) hooks.goGrid(note.grid); }
    else { const view = viewOf(note, {origin:hooks.origin(), size:hooks.size(), things:hooks.things()}); if (view) hooks.go(view, !!note.rest, glide); else if (glide) hooks.start(); }
    if (open && note.open) hooks.openTinka(note.open);
  }
  // A tab that stayed open: nothing moved, but things may have come in.
  returned() { this.arriving = Date.now() + ARRIVE_MS; this.updated(); }
  updated() {
    if (!this.ready || !this.touched || this.back || Date.now() > (this.arriving || 0)) return;
    this.say({at:this.touched});
  }

  // ---- The line ----
  say(note) {
    // Since you really read here: a glance in between has not made anything old.
    const since = note.read || note.at;
    this.fresh = newSince(this.hooks.board(), since);
    if (!worthSaying(note, this.fresh.length, Date.now())) return this.hush();
    this.draw(inline(relDate(since)), [...(this.fresh.length ? [['fresh', words.fresh(this.fresh.length), 'tk-tonal']] : []), ['start', words.start]]);
  }
  offerBack(note) { this.back = note; this.draw('', [['back', words.back], ['close', '']]); }
  hush() { this.line.hidden = true; this.line.replaceChildren(); }
  draw(text, buttons) {
    const make = (tag, className, content) => Object.assign(document.createElement(tag), {className, textContent:content});
    const nodes = buttons.map(([act, label, tone = '']) => {
      const button = make('button', `tk-btn tk-sm ${tone}`, label); button.type = 'button'; button.dataset.place = act;
      if (act === 'close') { button.classList.add('tk-icon'); button.setAttribute('aria-label', 'Close'); button.innerHTML = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5.5 5.5 9 9m0-9-9 9"/></svg>'; }
      return button;
    });
    if (text) { const when = make('span', 'place-when', ''); when.append(make('span', '', 'You were here '), text); nodes.unshift(when); }
    this.line.replaceChildren(...nodes); this.line.hidden = false;
  }
  async press(act) {
    if (!act) return;
    if (act === 'close') { this.back = null; return this.hush(); }
    if (act === 'back') { const note = this.back; this.back = null; this.hush(); this.show(note, {open:true, glide:true}); this.held = false; return this.later(); }
    // Looking at the start or at what is new keeps your place until you have read there.
    const place = this.capture();
    this.save(); this.reading = new Reading(); this.held = true;
    if (act === 'fresh') await this.hooks.reveal(this.fresh); else this.hooks.start();
    this.offerBack({at:Date.now(), ...place});
  }
}
