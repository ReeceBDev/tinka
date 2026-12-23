// Words a person is typing, kept in this browser (localStorage) from shortly after each key until
// they are saved. A reload, a closed tab, a crash or an update of Tinka leaves them behind, and the
// next page on the same scope takes them over.
//
// Three rules hold for everything kept here:
// 1. An entry goes only when its words were saved or the person threw them away. Reading it, or
//    something else coming back first, never removes it.
// 2. One comes back at a time for one place, the newest first. While a page has an entry of its own
//    for that place it cannot take another; the next one waits until that one is saved or thrown away.
// 3. Entries of other pages are asked for only when a page loads or a person opens that place.
//
// Every page owns its entries, one key each, so two tabs never overwrite each other. Another page may
// take an entry once its owner is gone: it said so when it closed (the `left` key), or, after a crash,
// the Web Lock it holds for as long as it lives is free.
export const TYPING_PAUSE = 300;
const PAGE = globalThis.crypto?.randomUUID?.() || String(Math.random()).slice(2);
const DAY = 86_400_000;
const lockName = owner => `tinka-typed/${owner}`;
const locks = globalThis.navigator?.locks;
let holding = false, leaving = false;
const leftKey = owner => `tinka/typed-left/${owner}`;
const sayLeft = storage => storage.setItem(leftKey(PAGE), String(Date.now()));
function hold() {
  if (holding) return; holding = true;
  locks?.request(lockName(PAGE), () => new Promise(() => {})).catch(() => {});
  // Words stored by a later pagehide listener say it themselves, in `put`.
  globalThis.addEventListener?.("pagehide", () => { leaving = true; try { if (owns(localStorage, PAGE)) sayLeft(localStorage); } catch {} });
  globalThis.addEventListener?.("pageshow", () => { leaving = false; try { localStorage.removeItem(leftKey(PAGE)); } catch {} });
}
function owns(storage, owner) {
  for (let i = 0; i < storage.length; i++) { const key = storage.key(i); if (key.includes("/typed/") && key.endsWith(`/${owner}`)) return true; }
  return false;
}

// Said once, by the page the person looks at: a document's editor runs in a frame of it.
function noRoom() {
  let page = globalThis; try { if (page.top.location.origin === page.location.origin) page = page.top; } catch {}
  page.dispatchEvent?.(new page.Event("tinka-words-unkept"));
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
    this.taken = new Map(); // Entries taken over whose old key still holds the only stored copy.
    if (page === PAGE) hold();
  }
  key(id, owner = this.page) { return `${this.prefix}${encodeURIComponent(id)}/${owner}`; }
  put(id, value, at = Date.now()) {
    const entry = {...value, at};
    try { this.storage.setItem(this.key(id), JSON.stringify(entry)); this.memory.delete(id); this.release(id); if (leaving && this.page === PAGE) sayLeft(this.storage); return true; }
    catch { this.memory.set(id, entry); noRoom(); return false; }
  }
  get(id) {
    if (this.memory.has(id)) return this.memory.get(id);
    try { return JSON.parse(this.storage.getItem(this.key(id)) || "null"); } catch { return null; }
  }
  /** Only for words that were saved or that the person threw away. */
  drop(id) { this.memory.delete(id); this.release(id); try { this.storage.removeItem(this.key(id)); } catch {} }
  /** IDs of the entries this page owns. */
  mine() {
    const ids = new Set(this.memory.keys()), end = `/${this.page}`;
    try { for (let i = 0; i < this.storage.length; i++) { const key = this.storage.key(i); if (key.startsWith(this.prefix) && key.endsWith(end)) ids.add(decodeURIComponent(key.slice(this.prefix.length, -end.length))); } } catch {}
    return [...ids];
  }
  // The old key of an entry taken over goes once its words are stored under this page, or are done with.
  release(id) {
    const old = this.taken.get(id); if (!old) return;
    this.taken.delete(id);
    try { this.storage.removeItem(old.key); if (!owns(this.storage, old.owner)) this.storage.removeItem(leftKey(old.owner)); } catch {}
  }
  /** Entries of other pages, newest first. */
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
    return found.sort((a, b) => (b.value.at || 0) - (a.value.at || 0));
  }
  // Offer one entry. It becomes this page's own only if `take` says true and this page has none for that place.
  offer({id, owner, key}, take) {
    let raw, value;
    try { raw = this.storage.getItem(key); value = raw && JSON.parse(raw); } catch {}
    if (!value || this.get(id) || take(id, value) !== true) return;
    this.taken.set(id, {key, owner});
    if (this.get(id)) { if (!this.memory.has(id)) this.release(id); } // `take` stored them already.
    else this.put(id, value, value.at);
  }
  /** Entries of pages that are gone, for places this page has nothing of its own for. */
  async gone() {
    const all = this.others().filter(entry => !this.get(entry.id)); if (!all.length) return all;
    let held = null; try { held = new Set((await locks.query()).held.map(lock => lock.name)); } catch {}
    return all.filter(({owner, value}) => {
      try { if (this.storage.getItem(leftKey(owner))) return true; } catch {}
      return held ? !held.has(lockName(owner)) : Date.now() - (value.at || 0) > DAY;
    });
  }
  /** At once: entries of pages that said they were closing. For a place the person opens. */
  claimLeft(take) {
    for (const entry of this.others()) {
      let left = null; try { left = this.storage.getItem(leftKey(entry.owner)); } catch {}
      if (left) this.offer(entry, take);
    }
  }
  /** Also entries of pages that are gone without a word (a crash). For a page that loads.
   *  `alive` offers those of open pages too: only for one that has said it is done with it. */
  async claim(take, {alive = false} = {}) {
    this.claimLeft(take);
    for (const entry of this.others()) {
      try {
        if (alive) this.offer(entry, take);
        else if (locks) await locks.request(lockName(entry.owner), {ifAvailable:true}, lock => { if (lock) this.offer(entry, take); });
        // Without locks nobody can tell whether that page still lives; a day without a letter decides.
        else if (Date.now() - (entry.value.at || 0) > DAY) this.offer(entry, take);
      } catch {}
    }
  }
}
