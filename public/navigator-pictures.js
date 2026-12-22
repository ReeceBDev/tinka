// The small pictures on the panel's rows. Images and text are drawn directly. A web Tinka has
// no stored picture, so it uses the sandboxed cover frame: loaded only once its row is in view,
// two at a time, at most FRAME_CAP alive, no pointer events, its icon showing until it is ready.
// The panel stays in the page while it is hidden, so a second opening loads nothing again.
import {escape as esc, resourceURL, remoteURL} from './workspace.js';
import {coverIcon, frameURL} from './board-covers.js';

const FRAME_CAP = 12, LOADING_CAP = 2, SETTLE_MS = 260, GIVE_UP_MS = 6000;
/** The one picture for a board's row: the newest thing on it that shows something. */
export const pictureOf = previews => previews.find(p => ['image', 'html'].includes(p?.kind)) || previews.find(Boolean) || null;
export function pictureHTML(preview, {id = '', title = '', board = false} = {}) {
  if (preview?.kind === 'board') preview = pictureOf(preview.tiles || []);
  const kind = preview?.kind, owner = preview?.itemId || id;
  let media = '';
  if (kind === 'image') {
    const src = preview.resource ? `${resourceURL(preview.resource)}?v=${encodeURIComponent(preview.revision || '')}` : remoteURL(preview.url);
    if (src) media = `<img src="${esc(src)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" draggable="false">`;
  } else if (kind === 'html' && owner && preview.resource) {
    media = `<iframe data-mini-src="${esc(frameURL(owner, preview.revision))}" data-preview-source="${esc(frameURL(owner, preview.revision))}" title="" sandbox="allow-scripts" tabindex="-1" aria-hidden="true" inert></iframe>`;
  } else if (kind === 'text' && String(preview.text || '').trim() && preview.text !== title) media = `<span class="navigator-pic-text">${esc(String(preview.text).slice(0, 160))}</span>`;
  return `<span class="navigator-pic${board ? ' is-board' : ''}" aria-hidden="true">${coverIcon(kind || (board ? 'board' : 'idea'))}${media}</span>`;
}

export class PictureFrames {
  constructor(root) {
    this.root = root; this.queue = new Set(); this.loading = new Map(); this.alive = new Set(); this.failed = new Set(); this.running = false;
    this.observer = new IntersectionObserver(entries => {
      for (const {target, isIntersecting} of entries) { target.inView = isIntersecting; if (isIntersecting) this.queue.add(target); else this.queue.delete(target); }
      this.pump();
    }, {root});
    addEventListener('message', event => {
      if (typeof event.data?.tinkaCoverReady !== 'string') return;
      for (const frame of this.loading.keys()) if (frame.contentWindow === event.source) { frame.setAttribute('data-cover-ready', ''); this.settled(frame); return; }
    });
    root.addEventListener('error', event => { if (event.target.matches?.('.navigator-pic img')) event.target.remove(); }, true);
  }
  /** Look after the frames now in the list; called after every render. */
  watch() {
    for (const frame of [...this.alive]) if (!frame.isConnected) { this.alive.delete(frame); this.settled(frame); }
    for (const frame of this.root.querySelectorAll('iframe[data-mini-src]')) if (!frame.watched) { frame.watched = true; this.observer.observe(frame); }
  }
  /** Frames wait until the panel has finished opening, so opening is never held up by them. */
  start() { clearTimeout(this.timer); this.timer = setTimeout(() => { this.running = true; this.pump(); }, SETTLE_MS); }
  stop() { clearTimeout(this.timer); this.running = false; }
  settled(frame) { clearTimeout(this.loading.get(frame)); if (this.loading.delete(frame)) this.pump(); }
  drop(frame) { this.alive.delete(frame); frame.removeAttribute('src'); frame.removeAttribute('data-cover-ready'); }
  pump() {
    if (!this.running) return;
    for (const frame of [...this.queue]) {
      if (this.loading.size >= LOADING_CAP) return;
      this.queue.delete(frame);
      const source = frame.dataset.miniSrc;
      if (!frame.isConnected || !frame.inView || this.failed.has(source) || frame.getAttribute('src') === source) continue;
      if (this.alive.size >= FRAME_CAP) {
        const away = [...this.alive].find(other => !other.inView && !this.loading.has(other));
        if (!away) { this.queue.add(frame); return; }
        this.drop(away);
      }
      this.alive.add(frame);
      this.loading.set(frame, setTimeout(() => { this.failed.add(source); this.drop(frame); this.settled(frame); }, GIVE_UP_MS));
      frame.setAttribute('src', source);
    }
  }
}
