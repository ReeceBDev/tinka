// Words a person is typing, kept in this browser (localStorage) from shortly after each key until
// they are saved. A reload, a closed tab, a crash or an update of Tinka leaves them behind, and the
// next page on the same scope takes them over.
//
// Every page owns its entries, one key each, so two tabs never overwrite each other. A page holds a
// Web Lock for as long as it lives; another page may take an entry only once that lock is gone.
export const TYPING_PAUSE = 300;
const PAGE = globalThis.crypto?.randomUUID?.() || String(Math.random()).slice(2);
const DAY = 86_400_000;
const lockName = owner => `tinka-typed/${owner}`;
const locks = globalThis.navigator?.locks;
const watched = new Set();
let holding = false;
function hold() {
  if (holding) return; holding = true;
  locks?.request(lockName(PAGE), () => new Promise(() => {})).catch(() => {});
}

/** Run `write` a moment after the last call, at the latest TYPING_PAUSE after the first one. */
export function whileTyping(write) {
  let timer = 0;
  const now = () => { clearTimeout(timer); timer = 0; write(); };
  return {soon() { timer ||= setTimeout(now, TYPING_PAUSE); }, now, stop() { clearTimeout(timer); timer = 0; }};
}

export class TypedWords {
  constructor(workspaceId, scope, {storage = globalThis.localStorage, page = PAGE} = {}) {
    this.prefix = `tinka/${workspaceId}/typed/${encodeURIComponent(scope)}/`;
    this.storage = storage; this.page = page;
    this.memory = new Map(); // What the browser refused to store stays with this page at least.
    if (page === PAGE) hold();
  }
  key(id, owner = this.page) { return `${this.prefix}${encodeURIComponent(id)}/${owner}`; }
  put(id, value) {
    const entry = {...value, at:Date.now()};
    try { this.storage.setItem(this.key(id), JSON.stringify(entry)); this.memory.delete(id); return true; }
    catch { this.memory.set(id, entry); return false; }
  }
  get(id) {
    if (this.memory.has(id)) return this.memory.get(id);
    try { return JSON.parse(this.storage.getItem(this.key(id)) || "null"); } catch { return null; }
  }
  drop(id) { this.memory.delete(id); try { this.storage.removeItem(this.key(id)); } catch {} }
  /** IDs of the entries this page owns. */
  mine() {
    const ids = new Set(this.memory.keys()), end = `/${this.page}`;
    try { for (let i = 0; i < this.storage.length; i++) { const key = this.storage.key(i); if (key.startsWith(this.prefix) && key.endsWith(end)) ids.add(decodeURIComponent(key.slice(this.prefix.length, -end.length))); } } catch {}
    return [...ids];
  }
  /** Entries other pages left behind or still hold, oldest first. */
  others() {
    const found = [];
    try {
      for (let i = 0; i < this.storage.length; i++) {
        const key = this.storage.key(i);
        if (!key.startsWith(this.prefix)) continue;
        const [id, owner] = key.slice(this.prefix.length).split("/");
        if (!owner || owner === this.page) continue;
        try { const value = JSON.parse(this.storage.getItem(key)); if (value) found.push({id:decodeURIComponent(id), owner, key, value}); } catch {}
      }
    } catch {}
    return found.sort((a, b) => (a.value.at || 0) - (b.value.at || 0));
  }
  /** Call `gone` once when a page that still holds entries here has closed. */
  watch(gone) {
    for (const {owner} of this.others()) {
      if (!locks || watched.has(owner)) continue;
      watched.add(owner);
      locks.request(lockName(owner), () => {}).then(gone, () => {}).finally(() => watched.delete(owner));
    }
  }
  /** Offer every entry whose page is gone to `take(id, value)`. Returning true makes it this page's
   *  own; anything else leaves it where it is, for a later look or another page. `alive` also offers
   *  what a page that is still open holds: only for one that has said it is done with it. */
  async claim(take, {alive = false} = {}) {
    for (const {id, owner, key} of this.others()) {
      const move = () => {
        const raw = this.storage.getItem(key); if (!raw) return;
        const value = JSON.parse(raw);
        // Without locks nobody can tell whether that page still lives; a day without a letter decides.
        if (!alive && !locks && Date.now() - (value.at || 0) < DAY) return;
        if (take(id, value) !== true) return;
        this.storage.removeItem(key);
        if (!this.get(id)) this.put(id, value);
      };
      try {
        if (locks && !alive) await locks.request(lockName(owner), {ifAvailable:true}, lock => { if (lock) move(); });
        else move();
      } catch {}
    }
  }
}
