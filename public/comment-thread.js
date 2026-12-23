// The Comment tool's floating thread card (Tinka 1.1, option A): opened from a pin beside it,
// in the floating-object style. Status chip, "On <target>", messages (people and agents look
// different; an agent's "Changed …" line), Looks good · Resolve / Not yet for addressed threads,
// resolve/reopen, edit and delete your own messages, and a reply composer with @ references
// (⌘↵ posts). Escape closes and keeps the draft; board keys never fire while typing here.
// On a narrow screen the card is a bottom sheet. An open card stays live: what changes elsewhere
// (status, replies, its target) is put into it in place, around whatever is being typed.
// API: lib/feedback.mjs (addComment, replyComment, setCommentStatus, editComment, deleteComment;
// GET /api/feedback).
import {esc, attachPicker, bindChips, chipElement, chipLabel, composerEmpty, composerValue, dropSent, startsWithSent, renderBody, setComposerValue, decorationLabel, itemLabel, refState} from "./comment-refs.js";

import {commentFacts} from "./workspace.js";
import {reconcileChildren} from "./reconcile.js";

const STATUS = {open:"Open", sent:"Sent to agent", working:"Agent working", addressed:"Addressed · check it", question:"Agent asks you", resolved:"Resolved"};
const ICON = {
  check:'<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m3.5 8.5 3 3 6-7"/></svg>',
  reopen:'<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8a4.5 4.5 0 1 0 1.3-3.2M3.5 3v2.5H6"/></svg>',
  close:'<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8"/></svg>',
  agent:'<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2.5 9.3 6.7 13.5 8 9.3 9.3 8 13.5 6.7 9.3 2.5 8 6.7 6.7Z"/></svg>',
};
const MOD = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? "⌘" : "Ctrl+";
let current = null; // the one open card
const inFlight = new Set(); // IDs of messages being sent, also by a card that has closed

function ensureStyle() {
  if (document.querySelector("link[data-comment-thread-css]")) return;
  const link = document.createElement("link"); link.rel = "stylesheet"; link.href = "/app/comment-thread.css"; link.dataset.commentThreadCss = ""; document.head.append(link);
}
function actorOf(board) {
  const a = board.feedback?.actor;
  return a && a.id ? {id:a.id, label:a.label || "You", kind:"human"} : {id:"human-local", label:"You", kind:"human"};
}
const when = iso => {
  const t = Date.parse(iso); if (!Number.isFinite(t)) return "";
  const m = Math.round((Date.now() - t) / 60000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : new Date(t).toLocaleDateString(undefined, {month:"short", day:"numeric"});
};
const avatar = author => author?.kind === "agent"
  ? `<span class="ct-avatar agent" title="${esc(author.label)} (agent)">${ICON.agent}</span>`
  : `<span class="ct-avatar" title="${esc(author?.label || "")}">${esc((author?.label || "?").trim()[0] || "?").toUpperCase()}</span>`;
const sameActor = (a, b) => !!a && !!b && a.id === b.id && (a.kind || "human") === (b.kind || "human");

// Drafts survive Escape, closing and reloading the tab (session only). From the moment a message is sent
// until it is known to be on the server, its draft also carries `sending`: the ID the message has there and
// each text sent under that ID that still starts the box unchanged. Trying again uses the same ID, which the
// server accepts once, so a message whose answer was lost never gets a second copy.
function draftStore(board) { return `tinka/${board.config?.workspaceId || "local"}/comment-card-drafts`; }
export function readDrafts(board) { try { return JSON.parse(sessionStorage.getItem(draftStore(board)) || "{}") || {}; } catch { return {}; } }
function saveDraft(board, key, value) {
  const all = readDrafts(board);
  if (value && (value.text || value.refs?.length)) all[key] = {...value, at:Date.now()}; else delete all[key];
  const keep = Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(0, 30);
  try { sessionStorage.setItem(draftStore(board), JSON.stringify(Object.fromEntries(keep))); } catch {}
  // The tab's copy goes with the tab; this one is there for the next (typed-return.js).
  if (all[key]) board.typed?.put(`comment:${key}`, value); else board.typed?.drop(`comment:${key}`);
}
export function adoptDraft(board, key, value) { saveDraft(board, key, value); }

const sentTexts = sending => sending.texts || (sending.text ? [sending.text] : []); // `text`: drafts from Tinka 1.21
/** Which of `texts` a message was posted with, whatever was done to it since; undefined when none of them. */
function postedText(message, texts) { const body = message.editHistory?.[0]?.body ?? message.body; return texts.find(text => text === body); }
/** What is left of {text, refs} without the posted text at its start. */
function without(board, {text, refs}, posted) {
  const box = document.createElement("div"); setComposerValue(box, board, text, refs);
  if (posted) dropSent(box, posted);
  return composerValue(box);
}
/** Drafts whose sent words are on the server keep only what was typed after them, as a reply. */
function settleDrafts(board, threadId, find) {
  const reply = `thread:${threadId}`;
  for (const [key, draft] of Object.entries(readDrafts(board))) {
    const message = draft.sending && find(draft.sending.id); if (!message) continue;
    const rest = without(board, draft, postedText(message, sentTexts(draft.sending)));
    saveDraft(board, key, null); saveDraft(board, readDrafts(board)[reply] ? key : reply, rest);
  }
}

// What the comment is on, as a ref (for "On …" and revealing it) and a label.
function targetOf(board, thread) {
  const a = thread.anchor || {}, snap = board.snapshot || {}, boardId = thread.boardId || snap.id;
  if (!thread.id && thread.targetLabel) { const t = targetOf(board, {...thread, targetLabel:undefined, id:"draft"}); return {...t, label:thread.targetLabel, ref:t.ref && {...t.ref, label:thread.targetLabel}}; }
  if (a.placementId) {
    const p = snap.placements?.find(x => x.id === a.placementId && !x.removedAt), item = p && snap.items?.[p.itemId];
    return {ref:{kind:"placement", id:a.placementId, boardId, label:thread.targetLabel || itemLabel(item)}, label:item ? itemLabel(item) : thread.targetLabel || "an item", gone:!p};
  }
  if (a.decorationId) {
    const d = snap.decorations?.find(x => x.id === a.decorationId);
    return {ref:{kind:"decoration", id:a.decorationId, boardId, label:thread.targetLabel || decorationLabel(d)}, label:d ? (thread.targetLabel || decorationLabel(d)) : thread.targetLabel || "a drawn element", gone:!d};
  }
  if (thread.itemId) {
    const item = snap.items?.[thread.itemId];
    return {ref:{kind:"item", id:thread.itemId, boardId, label:thread.targetLabel || itemLabel(item)}, label:item ? itemLabel(item) : thread.targetLabel || "an item", gone:!item};
  }
  return {ref:null, label:"the board", gone:false};
}

// Where the pin is on screen. A rect with no size is a point where a pin sits (the pin is
// drawn up and to the right of its point), so it grows to the pin's footprint.
function pinBox(rect) {
  if (!rect) return null;
  const left = rect.left ?? rect.x, top = rect.top ?? rect.y, w = rect.width ?? (rect.right - left) ?? 0, h = rect.height ?? (rect.bottom - top) ?? 0;
  if (![left, top].every(Number.isFinite)) return null;
  if (!w && !h && !left && !top) return null; // an element that is not laid out reports all zeros
  if (w < 4 && h < 4) return {left:left - 8, right:left + 32, top:top - 36, bottom:top + 6};
  return {left, top, right:left + w, bottom:top + h};
}
// The live rect of the card's pin on the board, or of its target or point when no pin shows.
function livePin(thread) {
  const id = thread?.id;
  const pin = id && document.querySelector(`.comment-pins [data-comment-pin="${CSS.escape(id)}"]`);
  const box = pin && pinBox(pin.getBoundingClientRect());
  return box && box.right > 0 && box.left < innerWidth && box.bottom > 0 && box.top < innerHeight ? box : null;
}
function liveRect(board, thread, anchor) {
  const a = thread?.anchor || anchor || {};
  const target = a.placementId ? document.querySelector(`#world [data-placement="${CSS.escape(a.placementId)}"]`)
    : a.decorationId ? document.querySelector(`#world [data-decoration="${CSS.escape(a.decorationId)}"]`) : null;
  const targetBox = target && pinBox(target.getBoundingClientRect());
  if (targetBox) return targetBox;
  // A point on the board: canvas units to screen through the world's position and zoom.
  const world = document.getElementById("world"), zoom = board.hooks?.zoom?.();
  if (a.kind === "point" && Number.isFinite(a.x) && Number.isFinite(a.y) && world && zoom) {
    const w = world.getBoundingClientRect(), o = board.origin || {x:0, y:0};
    return pinBox({left:w.left + (a.x + o.x) * zoom, top:w.top + (a.y + o.y) * zoom, width:0, height:0});
  }
  return null;
}
const overlaps = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
/** Beside the pin: right, then left, below, above; the first side with room, never over the pin. */
function place(card, rect) {
  if (innerWidth <= 760) { card.classList.add("ct-sheet"); card.style.left = card.style.top = ""; return; }
  card.classList.remove("ct-sheet");
  const width = card.offsetWidth || 340, height = card.offsetHeight || 300, gap = 12, m = 8, minTop = 60, maxBottom = innerHeight - 12;
  const pin = pinBox(rect);
  if (!pin) { card.style.left = `${Math.round(innerWidth - width - 16)}px`; card.style.top = `${minTop + 12}px`; return; }
  const clampX = x => Math.max(m, Math.min(innerWidth - width - m, x)), clampY = y => Math.max(minTop, Math.min(maxBottom - height, y));
  const midY = clampY(pin.top - 40), midX = clampX(pin.left - 24);
  const sides = [
    {room:innerWidth - m - (pin.right + gap), need:width, left:pin.right + gap, top:midY},
    {room:pin.left - gap - m, need:width, left:pin.left - gap - width, top:midY},
    {room:maxBottom - (pin.bottom + gap), need:height, left:midX, top:pin.bottom + gap},
    {room:pin.top - gap - minTop, need:height, left:midX, top:pin.top - gap - height},
  ];
  let pick = sides.find(side => side.room >= side.need);
  if (!pick) pick = [...sides].sort((a, b) => b.room / b.need - a.room / a.need)[0];
  let left = clampX(pick.left), top = clampY(pick.top);
  // Clamping must not slide the card back over the pin.
  if (overlaps({left, top, right:left + width, bottom:top + height}, pin)) {
    if (pick === sides[0] || pick === sides[1]) top = pin.bottom + gap + height <= maxBottom ? pin.bottom + gap : Math.max(minTop, pin.top - gap - height);
    else left = pin.right + gap + width <= innerWidth - m ? pin.right + gap : Math.max(m, pin.left - gap - width);
  }
  card.style.left = `${Math.round(left)}px`; card.style.top = `${Math.round(top)}px`;
}

/** Close the open card (its draft is kept). */
export function closeThreadCard() { current?.close(false); }

/** Open a thread's card beside `anchorRect` (the pin's client rect). Resolves when it closes. */
export function openThreadCard(board, threadId, anchorRect) {
  return showCard(board, {threadId, anchorRect});
}
/** The composer for a new comment at `anchor` (an API anchor). Resolves with the posted
 *  thread's ID, or null when closed without posting. */
export function createThread(board, anchor, anchorRect, {itemId, targetLabel} = {}) {
  // Resolves as soon as the comment is posted (the card stays open on the new thread), or with
  // null when the composer closes first.
  return new Promise(resolve => { showCard(board, {anchor, anchorRect, itemId, targetLabel, onCreated:resolve}).then(result => resolve(result?.created || null)); });
}

function showCard(board, {threadId = null, anchor = null, anchorRect = null, itemId = null, targetLabel = null, onCreated = null}) {
  current?.close(false);
  ensureStyle();
  const actor = actorOf(board);
  const card = document.createElement("section");
  card.className = "ct-card"; card.setAttribute("role", "dialog"); card.setAttribute("aria-label", threadId ? "Comment thread" : "New comment");
  card.dataset.commentCard = threadId || "new";
  document.body.append(card);
  let thread = null, closed = false, settle, created = null, editing = null, confirmDelete = null, picker = null, rect = anchorRect, busy = false;
  let seen = 0, editBase = null, editPicker = null, pressed = false, stale = false, retry = 0;
  let sending = null, reached = null, composing = false, editBox = null;
  const done = new Promise(resolve => { settle = resolve; });
  const draftKey = () => threadId ? `thread:${threadId}` : `new:${board.snapshot?.id}:${JSON.stringify(anchor || {})}:${itemId || ""}`;
  let composer = null;
  // The pin's rect as given, or (when none, or not laid out) the live pin or target on the board.
  const currentRect = () => { const t = thread || (threadId ? {id:threadId} : null); return livePin(t) || pinBox(rect) || liveRect(board, t, anchor); };
  // Opened from a list or a link, the board may still be panning to the pin: follow it until it
  // stops moving (a few frames), then stay put.
  let settling = 0;
  function settlePlace() {
    const run = ++settling; let last = "", still = 0, frames = 0;
    const step = () => {
      if (closed || run !== settling) return;
      const r = currentRect(), key = r ? `${Math.round(r.left)},${Math.round(r.top)}` : "none";
      place(card, r);
      still = key === last ? still + 1 : 0; last = key;
      if (still < 3 && ++frames < 90) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }
  // Only an open card saves: once closed, its box is older than the draft a later card may have saved.
  const persist = () => { if (composer && !closed) saveDraft(board, draftKey(), {...composerValue(composer), ...(sending ? {sending} : {})}); };

  async function read() {
    // A new comment whose answer was lost is looked for under the ID it was sent with. While a message is not
    // known to have arrived, its first words count, even if it was edited or deleted since. A card that is
    // opening reads the thread before its draft, so any draft still being sent asks for them.
    const unsure = sending || Object.values(readDrafts(board)).some(draft => draft.sending);
    const params = new URLSearchParams({threadId:threadId || sending.id, includeBodies:"true", ...(unsure ? {includeHistory:"true", includeDeleted:"true"} : {})});
    const data = await board.client.get(`/api/feedback?${params}`);
    if (Number.isSafeInteger(data.revision)) board.client.revision = Math.max(board.client.revision || 0, data.revision);
    if (!data.threads?.[0]) throw new Error("This comment is no longer available.");
    return data;
  }
  // Reads can overlap (a post and a live update); an older one never replaces a newer one.
  function accept(data) { if (!thread || data.revision >= seen) { thread = data.threads[0]; seen = data.revision; } if (sending && composer && find(sending.id)) clearSent(find(sending.id)); }
  const find = id => thread && [thread, ...(thread.replies || [])].find(m => m.id === id);
  function arrive(data) { become(data.threads[0].id); accept(data); }
  async function load() { accept(await read()); }
  async function write(type, data, lost = null) {
    if (busy) return null; busy = true; card.setAttribute("aria-busy", "true");
    try {
      const guarded = ['setCommentStatus','editComment','deleteComment'].includes(type);
      // An edit is checked against the words it started from, not a newer version that arrived meanwhile.
      const message = type === 'editComment' && editBase || (data.messageId ? thread.replies?.find(m=>m.id===data.messageId) : thread);
      const facts = guarded ? commentFacts(thread,message,type === 'setCommentStatus' ? ['status','to'] : ['body','refs','deletedAt']) : null;
      const result = guarded ? await board.client.guarded(type,data,facts) : await board.client.write(type,data);
      board.onCommentsChanged?.(); board.feedback?.reload?.().catch?.(() => {});
      return result || {};
    } catch (error) {
      if (lost) return await lost(error);
      status(error.message, true); return null;
    }
    finally { busy = false; card.removeAttribute("aria-busy"); }
  }
  function status(message, error = false) { const el = card.querySelector(".ct-status"); if (el) { el.textContent = message; el.setAttribute("role", error ? "alert" : "status"); } }

  function messageHTML(m, root) {
    const own = sameActor(m.author, actor) && !m.deletedAt;
    const tools = own && !editing ? `<span class="ct-msg-tools"><button type="button" class="ct-link" data-act="edit" data-id="${esc(m.id)}">Edit</button><button type="button" class="ct-link" data-act="delete" data-id="${esc(m.id)}">Delete</button></span>` : "";
    const confirm = confirmDelete === m.id ? `<div class="ct-confirm" role="alert">Delete this ${root ? "comment" : "reply"}? <button type="button" class="tk-btn tk-sm ct-danger" data-act="delete-yes" data-id="${esc(m.id)}">Delete</button><button type="button" class="tk-btn tk-sm" data-act="delete-no">Keep</button></div>` : "";
    return `<article class="ct-msg ${m.author?.kind === "agent" ? "ct-agent" : "ct-human"} ${m.deletedAt ? "ct-deleted" : ""}" data-msg="${esc(m.id)}">${avatar(m.author)}<div class="ct-msg-main">
      <div class="ct-msg-head"><span class="ct-who">${esc(m.author?.label || "Someone")}</span>${m.author?.kind === "agent" ? '<span class="ct-agent-tag">Agent</span>' : ""}<time datetime="${esc(m.createdAt)}">${esc(when(m.createdAt))}</time>${m.editedAt && !m.deletedAt ? '<span class="ct-edited">edited</span>' : ""}${tools}</div>
      <div class="ct-body" data-body="${esc(m.id)}"></div>${m.changes?.length ? `<div class="ct-changes" data-changes="${esc(m.id)}"><span>Changed</span></div>` : ""}${confirm}</div></article>`;
  }
  // The header and the messages as they are now, as detached elements.
  function content() {
    const isNew = !thread, st = thread?.status || (thread?.resolved ? "resolved" : "open");
    const target = thread ? targetOf(board, thread) : targetOf(board, {anchor, itemId, targetLabel, boardId:board.snapshot?.id});
    const on = target.gone ? `Was on <b>${esc(target.label)}</b> · deleted` : target.ref ? `On <button type="button" class="ct-on-target" data-act="target">${esc(target.label)}</button>` : "On the board";
    const last = thread?.statusHistory?.at(-1);
    const VERB = {open:"reopened it", sent:"sent it to the agent", working:"is working on it", addressed:"addressed it", question:"asked you", resolved:"resolved it"};
    const activity = last && last.actor && (thread.statusHistory.length > 1 || last.status !== "open") ? `<p class="ct-activity">${esc(last.actor.label)} ${esc(VERB[last.status] || last.status)} · ${esc(when(last.at))}${last.note ? ` — ${esc(last.note)}` : ""}</p>` : "";
    const messages = thread ? [{...thread, id:thread.id, root:true}, ...(thread.replies || [])].filter(m => !m.deletedAt || m.root || editing === m.id) : [];
    const decide = st === "addressed" ? `<div class="ct-decide"><button type="button" class="tk-btn tk-sm tk-primary" data-act="looks-good">${ICON.check}<span>Looks good · Resolve</span></button><button type="button" class="tk-btn tk-sm" data-act="not-yet">Not yet</button></div>` : "";
    const head = document.createElement("header"), scroll = document.createElement("div"); head.className = "ct-head"; scroll.className = "ct-scroll";
    head.innerHTML = `${isNew ? '<b class="ct-title">New comment</b>' : `<span class="ct-state" data-state="${esc(st)}">${esc(STATUS[st] || st)}</span>`}
        ${!isNew ? `<button type="button" class="tk-btn tk-icon ct-icon" data-act="toggle" aria-label="${st === "resolved" ? "Reopen" : "Resolve"}" title="${st === "resolved" ? "Reopen" : "Resolve"}">${st === "resolved" ? ICON.reopen : ICON.check}</button>` : ""}
        <button type="button" class="tk-btn tk-icon ct-icon" data-act="close" aria-label="Close" title="Close (Esc)">${ICON.close}</button>
        <span class="ct-on">${on}</span>`;
    scroll.innerHTML = `${target.gone ? '<p class="ct-detached">The thing this was pinned to is gone. The pin stays where it was.</p>' : ""}${activity}${messages.map(m => messageHTML(m, !!m.root)).join("")}${decide}`;
    // bodies and chips (DOM, never HTML from the server)
    for (const m of messages) {
      const body = scroll.querySelector(`[data-body="${CSS.escape(m.id)}"]`);
      if (editing === m.id) {
        const box = document.createElement("div"); box.className = "ct-composer ct-edit"; box.contentEditable = "true"; box.setAttribute("role", "textbox"); box.setAttribute("aria-label", "Edit message");
        setComposerValue(box, board, m.body, m.refs || []); body.replaceWith(box);
        const row = document.createElement("div"); row.className = "ct-row"; row.innerHTML = `<span class="ct-hint ct-keys">${MOD}↵ saves · Esc cancels</span><button type="button" class="tk-btn tk-sm" data-act="edit-cancel">Cancel</button><button type="button" class="tk-btn tk-sm tk-primary" data-act="edit-save" data-id="${esc(m.id)}">Save</button>`;
        box.after(row); continue;
      }
      if (m.deletedAt) { body.innerHTML = '<span class="ct-gone">Comment deleted</span>'; continue; }
      body.append(renderBody(board, m.body, m.refs || []));
      const ch = scroll.querySelector(`[data-changes="${CSS.escape(m.id)}"]`);
      if (ch) for (const c of m.changes) ch.append(chipElement({...c, label:chipLabel(board, c)}, {state:refState(board, c)}));
    }
    return {head, scroll, status:isNew ? "draft" : st, placeholder:isNew ? "Comment… type @ to reference" : st === "addressed" || st === "question" ? "Reply… goes back to the agent" : "Reply… @ to reference"};
  }
  // Built once. From then on the reply box is never replaced: update() changes what is around it.
  function render() {
    if (closed) return;
    const next = content();
    const forAgent = !thread ? `<label class="ct-for-agent"><input type="checkbox" data-for-agent ${anchor?.forAgent === false ? "" : "checked"}> For the agent</label>` : "";
    card.innerHTML = `<footer class="ct-foot"><div class="ct-composer" contenteditable="true" role="textbox" aria-multiline="true"></div>
        <div class="ct-row"><span class="ct-hint ct-keys">${MOD}↵ to post</span><span class="ct-status" role="status"></span>${forAgent}<button type="button" class="tk-btn tk-sm tk-primary" data-act="post"></button></div></footer>`;
    composer = card.querySelector(".ct-composer");
    card.prepend(next.head, next.scroll); dress(next);
    const box = draftKey();
    board.typed?.claimLeft((id, {at, ...value}) => id === `comment:${box}` && !readDrafts(board)[box] && (saveDraft(board, box, value), true));
    if (thread) settleDrafts(board, threadId, find);
    const saved = readDrafts(board)[draftKey()];
    if (saved) { setComposerValue(composer, board, saved.text, saved.refs); sending = saved.sending ? {id:saved.sending.id, texts:sentTexts(saved.sending)} : null; }
    picker = attachPicker(composer, board, {onChange:persist});
    composer.addEventListener("beforeinput", () => changing());
    composer.addEventListener("input", () => { changing({}); persist(); });
    composer.addEventListener("compositionstart", () => { composing = true; });
    composer.addEventListener("compositionend", () => { composing = false; setTimeout(() => { if (reached && !composing && !closed) clearSent(reached); }, 0); });
    settlePlace();
  }
  // What the state and the open message edit mean for the rest of the card.
  function dress(next) {
    const label = thread ? "Reply" : "Comment", button = card.querySelector('[data-act="post"]');
    card.dataset.status = next.status; composer.dataset.placeholder = next.placeholder; composer.setAttribute("aria-label", label);
    if (button.textContent !== label) button.textContent = label;
    if (thread) card.querySelector(".ct-for-agent")?.remove();
    const box = card.querySelector(".ct-edit");
    if (box !== editBox) { editPicker?.close(); editBox = box; editPicker = box && attachPicker(box, board); }
  }
  // What changed elsewhere goes into the open card in place: the reply box, an edit in progress, the
  // focus and the reading position are left alone, and only what differs is touched.
  function update() {
    const scroll = card.querySelector(".ct-scroll"); if (closed || !scroll) return;
    const focused = card.contains(document.activeElement) ? document.activeElement : null, next = content();
    const messages = () => [...scroll.querySelectorAll(".ct-msg")], known = new Set(messages().map(el => el.dataset.msg));
    const top = scroll.scrollTop, atEnd = top + scroll.clientHeight >= scroll.scrollHeight - 4;
    const reading = top > 0 && messages().find(el => el.offsetTop + el.offsetHeight > scroll.offsetTop + top), offset = reading && reading.offsetTop - top;
    reconcileChildren(card.querySelector(".ct-head"), next.head); reconcileChildren(scroll, next.scroll);
    dress(next);
    // At the end of the thread, a new message comes into view from its first line; further up, or with a
    // message being edited, nothing moves.
    const added = messages().find(el => !known.has(el.dataset.msg));
    if (atEnd && added && !editing) scroll.scrollTop = added.offsetTop - scroll.offsetTop; else if (reading?.isConnected) scroll.scrollTop = reading.offsetTop - offset;
    // The card moves only to stay on screen and off its pin, which the board may have moved.
    const box = card.getBoundingClientRect(), pin = livePin(thread);
    if (!card.classList.contains("ct-sheet") && (box.bottom > innerHeight - 8 || pin && overlaps(box, pin))) place(card, currentRect());
    picker?.position(); editPicker?.position();
    if (focused && !focused.isConnected) { card.tabIndex = -1; card.focus({preventScroll:true}); }
  }
  // After something the person did: the last message's outcome goes, and the card shows the new state.
  function redraw() { status(""); update(); }
  // The caret goes to a box, where it was or at the end of the text, unless the person is typing somewhere.
  function focusBox(box) {
    if (closed || !box || document.activeElement?.closest?.('input,textarea,select,[contenteditable="true"]')) return;
    const s = getSelection(), inside = s.rangeCount && box.contains(s.anchorNode);
    box.focus({preventScroll:true}); if (!inside) caretToEnd(box);
  }
  // A card that opens with saved words goes on after them.
  function openBox() { composer.focus({preventScroll:true}); if (!composerEmpty(composer)) { caretToEnd(composer); composer.scrollTop = composer.scrollHeight; } }
  // Something changed on the board. A press on the card finishes first, so its click lands. A failed
  // read is tried once more; after that the next change brings the card up to date.
  async function refresh(again = true) {
    clearTimeout(retry); if (closed) return;
    let data = null;
    if (threadId || sending) try { data = await read(); } catch (error) { if (threadId) console.warn("Comment unavailable:", error.message); if (again && !closed) retry = setTimeout(() => refresh(false), 1500); return; }
    if (pressed) { stale = true; return; }
    if (data && !closed) arrive(data);
    update();
  }
  const release = () => { if (!pressed) return; pressed = false; setTimeout(() => { if (stale && !pressed) { stale = false; refresh(); } }, 0); };
  // An edit about to touch the words being sent: they are no longer what was sent.
  function changing(options = {before:true}) { if (sending) sending.texts = sending.texts.filter(text => startsWithSent(composer, text, options)); }
  // The message being sent is on the server: only what was typed after it stays in the box and the draft.
  // Text being composed (an input method, dictation) is left alone until it is finished.
  function clearSent(message) {
    if (!sending) { reached = null; return; }
    reached = message; if (composing) return;
    const posted = postedText(message, sending.texts); if (posted) dropSent(composer, posted);
    sending = reached = null;
    status(""); picker?.find(); persist();
  }
  async function post() {
    if (reached) clearSent(reached);
    if (reached || busy || composerEmpty(composer)) return; // reached: sent words wait for the input method
    if (inFlight.has(sending?.id)) return status("Still sending…");
    let part = composerValue(composer);
    while (part?.text) part = await deliver(part);
  }
  // Sends one message. When an earlier attempt turns out to have arrived, nothing was added: returns the
  // part of this one that is not posted yet.
  async function deliver({text, refs}) {
    const before = sending?.texts || [], again = !!sending, id = sending?.id || `${threadId ? "reply" : "comment"}-${crypto.randomUUID()}`;
    sending = {id, texts:[...before.filter(sent => sent !== text), ...(startsWithSent(composer, text) ? [text] : [])]}; persist(); inFlight.add(id);
    let result; try { result = await send(id, text, refs, again); } finally { inFlight.delete(id); }
    if (!result) return null;
    const message = result.earlier || {body:text};
    // Closed meanwhile: a card opened since then, or the saved draft, holds the words.
    if (closed) { current?.posted(id, message); settleDrafts(board, threadId, posted => posted === id && message); return null; }
    if (sending?.id === id) clearSent(message);
    // Edited since, with its first words not at hand: taken as posted rather than sent twice.
    const rest = result.earlier && !reached && (message.editHistory || !message.editedAt) ? without(board, {text, refs}, postedText(message, [...before, text])) : null;
    if (rest?.text) return rest;
    focusBox(composer);
    await reload();
    return null;
  }
  async function send(id, text, refs, again) {
    // An answer that failed says little about the message: it may be there, from this attempt or an earlier one.
    const lost = async error => {
      if (!find(id) && again && error.conflict && !closed) try { arrive(await read()); } catch {}
      const earlier = find(id); if (earlier) return {earlier};
      (closed ? current : self)?.failed(id, error, again); return null;
    };
    if (threadId) return write("replyComment", {threadId, id, author:actor, body:text, refs}, lost);
    const forAgent = card.querySelector("[data-for-agent]")?.checked;
    const target = targetOf(board, {anchor, itemId, targetLabel, boardId:board.snapshot?.id});
    const result = await write("addComment", {boardId:board.snapshot.id, ...(itemId ? {itemId} : {}), ...(anchor ? {anchor:cleanAnchor(anchor)} : {}),
      id, author:actor, body:text, refs, ...(forAgent ? {to:{kind:"agent"}} : {}), ...(targetLabel ? {targetLabel:String(targetLabel).slice(0, 120)} : target.ref && anchor?.decorationId ? {targetLabel:target.label.slice(0, 120)} : {})}, lost);
    if (result) become(id);
    return result;
  }
  // The new comment is on the server: this is its thread's card from now on.
  function become(id) {
    if (threadId) return;
    if (!closed) saveDraft(board, draftKey(), null);
    threadId = created = id; persist();
    card.dataset.commentCard = threadId; card.setAttribute("aria-label", "Comment thread");
    onCreated?.(threadId);
  }
  async function reload() { if (closed) return; try { await load(); redraw(); } catch (error) { status(error.message, true); } }
  async function setStatus(statusValue) {
    const result = await write("setCommentStatus", {threadId:thread.id, actor, status:statusValue});
    if (result) await reload();
    if (editing) focusBox(editBox);
    return result;
  }

  card.addEventListener("click", async event => {
    const button = event.target.closest("[data-act]"); if (!button) return;
    const act = button.dataset.act, id = button.dataset.id;
    if (act === "close") return close(false);
    if (act === "post") return post();
    if (act === "target") { const t = targetOf(board, thread || {anchor, itemId, boardId:board.snapshot?.id}); if (t.ref) board.revealRef?.(t.ref); return; }
    if (act === "toggle") { await setStatus(card.dataset.status === "resolved" ? "open" : "resolved"); return; }
    if (act === "looks-good") { await setStatus("resolved"); return; }
    if (act === "not-yet") { await setStatus("open"); focusBox(composer); return; }
    if (act === "edit") { editing = id; editBase = [thread, ...(thread.replies || [])].find(m => m.id === id); confirmDelete = null; redraw(); editBox?.focus(); caretToEnd(editBox); return; }
    if (act === "edit-cancel") { editing = null; redraw(); return; }
    if (act === "edit-save") return saveEdit(id);
    if (act === "delete") { confirmDelete = id; editing = null; redraw(); card.querySelector('[data-act="delete-yes"]')?.focus(); return; }
    if (act === "delete-no") { confirmDelete = null; redraw(); return; }
    if (act === "delete-yes") {
      const result = await write("deleteComment", {threadId:thread.id, ...(id !== thread.id ? {messageId:id} : {}), actor});
      if (!result) return;
      confirmDelete = null;
      if ((result.threadDeleted ?? result.result?.threadDeleted)) return close(false);
      await reload();
    }
  });
  async function saveEdit(id) {
    const box = editBox; if (!box || composerEmpty(box)) return;
    const {text, refs} = composerValue(box), saved = JSON.stringify({text, refs});
    const result = await write("editComment", {threadId:thread.id, ...(id !== thread.id ? {messageId:id} : {}), actor, body:text, refs});
    if (!result) return;
    // Words typed while it was saving stay in the open edit, which now starts from the saved version.
    const more = box === editBox && JSON.stringify(composerValue(box)) !== saved;
    if (more) editBase = {...editBase, body:text, refs}; else if (box === editBox) editing = null;
    await reload();
    if (more) status("Saved. What you typed since then is not saved yet.");
  }
  // Keys: ⌘↵ posts or saves, Escape cancels an edit or closes the card (keeping the draft).
  // Nothing typed here reaches the board's shortcuts.
  card.addEventListener("keydown", event => {
    event.stopPropagation();
    if (event.isComposing) return;
    const inEdit = event.target.closest?.(".ct-edit");
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); if (inEdit) saveEdit(editing); else if (event.target.closest?.(".ct-composer")) post(); return; }
    if (event.key === "Escape") {
      event.preventDefault();
      if (inEdit) { editing = null; redraw(); focusBox(composer); return; }
      if (confirmDelete) { confirmDelete = null; redraw(); return; }
      close(false);
    }
  });
  for (const type of ["keyup", "keypress"]) card.addEventListener(type, event => event.stopPropagation());
  card.addEventListener("paste", event => {
    const target = event.target.closest?.(".ct-composer"); if (!target) return;
    event.preventDefault(); event.stopPropagation();
    if (target === composer) changing();
    document.execCommand("insertText", false, event.clipboardData?.getData("text/plain") || "");
  });
  for (const type of ["copy", "cut"]) card.addEventListener(type, event => event.stopPropagation());
  bindChips(card, board);
  card.addEventListener("pointerdown", event => { if (event.button === 0) pressed = true; }, true);
  for (const type of ["pointerup", "pointercancel", "contextmenu"]) addEventListener(type, release, true);
  // A press outside closes the card (the draft stays); pins and the palette open their own.
  const outside = event => { if (!card.contains(event.target) && !event.target.closest?.(".cref-picker")) close(false); };
  const onResize = () => place(card, currentRect());
  setTimeout(() => document.addEventListener("pointerdown", outside, true), 0);
  addEventListener("resize", onResize);

  function close() {
    if (closed) return;
    persist(); closed = true;
    if (reached && sending) settleDrafts(board, threadId, id => id === sending.id && reached);
    picker?.close(); editPicker?.close(); clearTimeout(retry);
    document.removeEventListener("pointerdown", outside, true); removeEventListener("resize", onResize);
    for (const type of ["pointerup", "pointercancel", "contextmenu"]) removeEventListener(type, release, true);
    card.remove(); if (current?.card === card) current = null;
    settle({created, threadId});
  }
  // How a message ended that this card shows as being sent, perhaps from an earlier card. A first attempt
  // that was refused is certain; otherwise the words may have arrived, or still arrive, and a read will tell.
  function failed(id, error, again) {
    if (sending?.id !== id) return;
    status(again && error.conflict && !error.code ? "Couldn't check whether this was already posted. Try again." : error.message, true);
    if (error.rejected && !again) { sending = reached = null; persist(); } else refresh();
  }
  function posted(id, message) { if (sending?.id !== id) return; if (threadId) clearSent(message); else refresh(); }
  const self = current = {card, close, refresh:() => refresh(), failed, posted, move(next) { rect = next; place(card, currentRect()); }, get threadId() { return threadId; }};

  if (threadId) {
    card.innerHTML = '<p class="ct-loading">Loading comment…</p>'; place(card, currentRect());
    load().then(() => { render(); if (composer) openBox(); }).catch(error => { card.innerHTML = `<p class="ct-loading" role="alert">${esc(error.message)}</p>`; });
  } else { render(); openBox(); if (sending) refresh(); }
  return done;
}
/** Keep the open card beside its pin as the board pans or zooms. */
export function moveThreadCard(anchorRect) { current?.move(anchorRect); }
/** Bring the open card up to date after a change elsewhere. */
export function refreshThreadCard() { return current?.refresh(); }
export function openThreadId() { return current?.threadId || null; }

function cleanAnchor(anchor) { const {forAgent, ...rest} = anchor || {}; return rest; }
function caretToEnd(el) { if (!el) return; const r = document.createRange(); r.selectNodeContents(el); r.collapse(false); const s = getSelection(); s.removeAllRanges(); s.addRange(r); }
