import {SelectionActionsMenu,MORE_SELECTION_ICON} from "./selection-actions.js";
import {HomeCanvas} from "./home-canvas.js";
import {watchChanges} from "./live.js";
import {newestBoardsFirst} from "./board-order.js";
import {reconcileChildren} from "./reconcile.js";
import {coverMarkup,observeCovers} from "./board-covers.js";
import {toDate,timeHTML,startLiveDates} from "./relative-dates.js";
import {HomePlaces,selectDot} from "./home-places.js";
import {containerMemberFor} from './containers.js';
import {renameField,boardRenamer} from "./rename-board.js";
import {
  WorkspaceClient,
  escape as esc,
  resourceURL,
  destinationDialog,
  makeDialog,
  newBoardDialog,
  enableOrganization,
  toast,
  showFailure,
} from "./workspace.js";
// Home view state shared by the graph Home and the legacy shelf (home.js owns the controls).
export const homeView = { sort: "updated" };
const DAY = 24 * 60 * 60e3;
const msOf = (value) => toDate(value)?.getTime() ?? NaN;
/** When a board last changed. A legacy board outside the shared workspace only has its last save;
 *  a workspace board without a date could not be worked out, and shows none. */
export const boardChanged = (board) => board.changed || (!board.ownerItemId && toDate(board.updatedAt || board.createdAt) ? { at: board.updatedAt || board.createdAt, basis: "atMost" } : null);
export const SORT_LABELS = { updated: "Last changed", created: "Newest created", az: "Name" };
/** Display order only. Equal dates keep source order; missing or invalid dates follow dated boards. */
export function sortHomeBoards(list, sort = homeView.sort) {
  if (sort === "az")
    return [...list].sort((a, b) => String(a.title || "").localeCompare(String(b.title || ""), undefined, { sensitivity: "base", numeric: true }));
  return newestBoardsFirst(list, sort === "created" ? undefined : (b) => boardChanged(b)?.at);
}
export const FALLBACK_ART = '<div class="sheet"></div><div class="sheet second"><b>Room for an idea.</b></div>';
/** A board's name and when it last changed. */
export function boardInfo(board, { star = false } = {}) {
  const created = msOf(board.createdAt), changed = boardChanged(board);
  const fresh = Number.isFinite(created) && Date.now() - created < DAY;
  return `<div class="board-info"><h3 title="${esc(board.title)}">${esc(board.title)}</h3><p>${star ? '<span class="board-star" role="img" aria-label="Favorite">★</span>' : ""}${fresh ? '<span class="tk-new">New</span>' : ""}${changed ? timeHTML(changed.at, { verb: changed.basis === "atMost" ? "No later than" : "Changed" }) : ""}</p></div>`;
}
/** Only when there is no board yet; the button at the top is always there. */
export const NEW_BOARD_CARD = '<button class="new-board empty-card" type="button"><span class="plus" aria-hidden="true">+</span><strong>New board</strong><small>A place for the first idea.</small></button>';
const CLOSE = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5.5 5.5 9 9m0-9-9 9"/></svg>';
// Places a marquee or an empty click must not start from.
const NOT_EMPTY = ".board-card,a,button,input,textarea,select,label,summary,[contenteditable],[role=dialog],[role=menu],[role=toolbar],dialog,.home-selection-bar";
const FIELD = "input,textarea,select,[contenteditable],[role=textbox],[role=dialog],[role=menu]";
/** From the first touch on Home, nothing more appears above the boards: they would slide away under the
 *  pointer. What stands there may change or go; more of it comes when Home is loaded again. */
class StillPlaces extends HomePlaces {
  watch() {
    const touches = ["pointermove", "pointerdown", "wheel", "scroll", "keydown"], touched = () => {
      for (const kind of touches) removeEventListener(kind, touched, true);
      this.room = { cards: this.grid.children.length, lines: new Set([...this.lines.children].map((line) => line.dataset.navKey)) };
    };
    for (const kind of touches) addEventListener(kind, touched, { capture: true, passive: true });
  }
  render(...facts) {
    if (this.room) {
      this.boards.splice(this.room.cards);
      const above = new Set(this.boards.map((place) => place.id));
      this.waiting = this.waiting.filter((entry) => above.has(entry.id) || this.room.lines.has(`ask-${entry.id}`));
    }
    super.render(...facts);
  }
}

export class WorkspaceHome {
  constructor(config) {
    this.config = config;
    this.client = new WorkspaceClient(config);
    this.client.onSettled=()=>this.drainLive();
    this.selected = new Set();
    this.archive = false;
    this.favorites = false;
    this.active = false;
  }
  async init() {
    const ws = await this.client.get("/api/workspace?view=home");
    if (!ws.enabled) {
      const box = document.createElement("section");
      box.className = "workspace-enable";
      box.innerHTML =
        '<p>Want to arrange shared ideas, nested boards and freeform canvases? Enable flexible organization for this project.</p><button type="button" class="tk-btn tk-tonal">Enable organization…</button>';
      document.querySelector(".shelf-heading").after(box);
      box.querySelector("button").onclick = () =>
        enableOrganization(this.config);
      return false;
    }
    this.active = true;
    this.workspace = ws;
    this.catalog = (await this.client.get("/api/boards")).boards || [];
    this.client.revision = ws.revision;
    const at = (id) => document.getElementById(id);
    at("home-away").hidden = false;
    this.starButton = document.querySelector("[data-favorites]");
    this.starButton.onclick = () => { this.favorites = !this.favorites; this.render(); };
    const show = (archive) => { this.archive = archive; this.favorites = false; this.selected.clear(); at("project-menu").hidePopover(); this.render(); };
    document.querySelector("[data-archive]").onclick = () => show(true);
    document.querySelector("[data-boards-back]").onclick = () => show(false);
    this.places = new StillPlaces(this.client, this.config, () => { this.liveDirty = true; void this.drainLive(); });
    // Home draws once with your boards in place; a slow one comes in after, as long as nobody has touched Home.
    const places = this.places.load(this.titles());
    const late = await Promise.race([places, new Promise((resolve) => setTimeout(resolve, 1500, true))]);
    this.places.watch();
    if (late) void places.then(() => this.renderLater());
    else { this.renderPlaces(); await this.places.pictured(); } // The live pages further down would keep these pictures waiting.
    // One floating selection bar, the same object as a board's.
    this.bar = document.createElement("div");
    this.bar.className = "home-selection-bar";
    this.bar.dataset.homeSelection = "";
    this.bar.setAttribute("role", "toolbar");
    this.bar.setAttribute("aria-label", "Selected boards");
    this.bar.hidden = true;
    document.body.append(this.bar);
    this.selectionActions = new SelectionActionsMenu();
    this.bar.addEventListener("click", (e) => {
      const b = e.target.closest("[data-home-action]");
      if (!b) return;
      if (b.dataset.homeAction === "more") {
        this.canvas.closeMenu();
        this.selectionActions.toggle({anchor:b,context:"home",attribute:"data-home-action",
          returnFocus:()=>this.bar.querySelector('[data-home-action="more"]'),
          entries:[...(this.selected.size===1?[{action:"rename",label:"Rename…"}]:[]),{action:"reference",label:"Add reference…"},"separator",
            {action:"archive",label:this.archive?"Restore everywhere":"Archive everywhere"},
            {action:"remove",label:"Remove from home…",danger:true}],
          run:action=>this.bulk(action)});
      } else {
        this.selectionActions.close();
        if (b.dataset.homeAction === "arrange") this.canvas.openMenu(b);
        else this.bulk(b.dataset.homeAction);
      }
    });
    this.canvas = new HomeCanvas(this);
    this.selectionGestures();
    this.render();
    this.liveDirty=false;
    this.stopLive=watchChanges(this.config,{onChange:()=>{this.liveDirty=true;return this.drainLive();},onConnection:connected=>{if(!connected&&document.body.classList.contains("tinka-updating"))return;document.getElementById("connection").textContent=connected?"":"Reconnecting";document.querySelector(".live")?.classList.toggle("offline",!connected);}});
    document.addEventListener("focusout",()=>queueMicrotask(()=>this.drainLive()));
    document.addEventListener("close",()=>this.drainLive(),true);
    return true;
  }
  async refresh() {
    const workspace = await this.client.get("/api/workspace?view=home");
    const catalog = (await this.client.get("/api/boards")).boards || [];
    // A read already in flight must not replace the facts under an open Arrange
    // menu, an active drag or a name being typed. Commit them only when that finishes.
    if(this.canvas?.menu || this.canvas?.drag || this.renaming){this.liveDirty=true;return;}
    this.workspace = workspace;this.catalog = catalog;
    this.client.revision = workspace.revision;
    this.render();
    // What you read there and what is new follow once they are known; nothing waits for them.
    void this.places.load(this.titles()).then(() => this.renderLater());
  }
  /** Draw what came in, but never under an open menu, a drag or a name being typed. */
  renderLater() {
    if (this.canvas?.menu || this.canvas?.drag || this.marquee || this.renaming) this.liveDirty = true;
    else this.render();
  }
  /** The boards on Home that are not put away, by name. */
  titles() {
    const items = new Map(this.workspace.items.map((i) => [i.id, i]));
    return new Map(this.workspace.boards.filter((b) => { const i = items.get(b.ownerItemId); return i && !i.archivedAt && !i.deletedAt; }).map((b) => [b.id, b.title]));
  }
  onHome() {
    const items = new Map(this.workspace.items.map((i) => [i.id, i]));
    const home = this.workspace.boards.filter((b) => this.workspace.homeBoardIds.includes(b.id) && items.has(b.ownerItemId) && !items.get(b.ownerItemId).deletedAt);
    return { away: home.filter((b) => items.get(b.ownerItemId).archivedAt), here: home.filter((b) => !items.get(b.ownerItemId).archivedAt) };
  }
  renderPlaces() {
    const { away, here } = this.onHome();
    this.places.render({ items: new Map(here.map((b) => [b.id, b.ownerItemId])), titles: this.titles(), away: new Set(away.map((b) => b.id)), selected: this.selected }, !this.archive);
  }
  async drainLive() {
    if(!this.liveDirty||this.liveRunning||this.canvas?.busy||this.canvas?.drag||this.canvas?.menu||this.client.pendingWrites||document.querySelector("dialog[open]")||this.renaming)return;
    this.liveRunning=true;
    try{while(this.liveDirty&&!this.renaming&&!this.canvas?.menu&&!this.canvas?.drag&&!document.querySelector("dialog[open]")){this.liveDirty=false;await this.refresh();}}
    catch{this.liveDirty=true;if(!document.body.classList.contains("tinka-updating"))document.getElementById("connection").textContent="Reconnecting";}
    finally{this.liveRunning=false;}
  }
  render() {
    const ws = this.workspace,
      items = new Map(ws.items.map((i) => [i.id, i]));
    const { away, here } = this.onHome();
    const starred = here.filter((b) => items.get(b.ownerItemId).review?.star);
    if (!starred.length) this.favorites = false;
    // Every board stands once: above, or here. Your favorites, the archive and your own arrangement are whole.
    const whole = this.archive || this.favorites || this.canvas.mode === "canvas";
    this.renderPlaces();
    const above = new Set(this.archive ? [] : this.places.shownBoards().map((place) => place.id));
    const legacy = (this.catalog || []).filter((b) => b.schemaVersion !== 2 && !this.archive && !this.favorites);
    this.shown = [...(this.archive ? away : this.favorites ? starred : here), ...legacy].filter((b) => whole || !above.has(b.id));
    const at = (id) => document.getElementById(id), rest = above.size > 0 && !whole;
    at("boards-heading").textContent = this.archive ? "Archived boards" : this.favorites ? "Favorites" : rest ? "Other boards" : "Boards";
    at("boards-heading").setAttribute("aria-level", above.size ? "2" : "1");
    at("board-count").textContent = this.shown.length || "";
    at("archive-count").textContent = away.length || "";
    at("favorite-count").textContent = starred.length;
    this.starButton.hidden = this.archive || !starred.length;
    this.starButton.setAttribute("aria-pressed", this.favorites);
    document.querySelector("[data-boards-back]").hidden = !this.archive;
    at("sort-button").hidden = !this.shown.length;
    document.querySelector(".shelf").hidden = rest && !this.shown.length;
    // Selection never outlives a board's place on this Home view.
    const present = new Set((this.archive ? away : here).map((b) => b.ownerItemId));
    for (const id of this.selected) if (!present.has(id)) this.selected.delete(id);
    const markup =
      sortHomeBoards(this.shown)
        .map((b) => {
          if (b.schemaVersion !== 2) return this.legacyCard(b);
          const i = items.get(b.ownerItemId),
            image = resourceURL(i.preview?.resource),
            cover = ws.boardCovers?.[b.id],
            selected = this.selected.has(i.id);
          const art = image
            ? `<img src="${esc(image)}" alt="" loading="lazy" decoding="async">`
            : !cover?.tiles?.length && !b.itemCount
              ? `<span class="board-empty">${b.drawnCount ? "Drawings only" : "Empty board"}</span>`
              : coverMarkup(cover, b.id);
          return `<article data-home-board="${esc(b.id)}" data-home-item="${esc(i.id)}" class="board-card${selected ? " workspace-home-selected" : ""}">${selectDot(i.id, b.title, selected)}<a class="board-link" href="/boards/${encodeURIComponent(b.id)}/"><div class="board-art" aria-hidden="true">${art}</div>${boardInfo(b, { star: i.review?.star })}</a></article>`;
        })
        .join("") || (this.archive ? '<p class="home-none">Nothing is archived.</p>' : NEW_BOARD_CARD);
    const grid = document.getElementById("board-grid"), template = document.createElement("template");
    template.innerHTML = markup;
    reconcileChildren(grid,template.content);
    this.coverObserver = observeCovers(grid,this.coverObserver);
    document.getElementById("connection").textContent = "";
    startLiveDates(document);
    document
      .querySelectorAll("[data-convert-legacy]")
      .forEach((b) => (b.onclick = () => enableOrganization(this.config)));
    this.canvas?.render();
    this.syncSelection();
  }
  /** Card state and the floating bar, without rebuilding the grid. */
  syncSelection() {
    for (const card of document.querySelectorAll("main .board-card[data-home-item]")) {
      const on = this.selected.has(card.dataset.homeItem);
      card.classList.toggle("workspace-home-selected", on);
      const dot = card.querySelector("[data-home-select]");
      if (!dot) continue;
      dot.setAttribute("aria-pressed", String(on));
      dot.setAttribute("aria-label", `${on ? "Deselect" : "Select"} ${card.querySelector("h3")?.textContent || "board"}`);
    }
    document.body.classList.toggle("home-selecting", this.selected.size > 0);
    if (this.marquee?.active) return; // The bar keeps its state until the box finishes.
    const n = this.selected.size, bar = this.bar;
    if (!n) {
      this.selectionActions.close();
      const hadFocus = bar.contains(document.activeElement);
      bar.hidden = true;
      bar.replaceChildren();
      if (hadFocus) document.querySelector("#board-grid .board-link, .place-go")?.focus({ preventScroll: true });
      return;
    }
    const markup = `<strong role="status">${n} selected</strong>${this.archive ? "" : this.canvas?.arrangeButton() || ""}<button type="button" class="tk-btn tk-sm" data-home-action="move">Move…</button><button type="button" class="tk-btn tk-sm tk-icon" data-home-action="more" aria-label="More selection actions" title="More selection actions" aria-haspopup="menu" aria-expanded="false">${MORE_SELECTION_ICON}</button><span class="tk-divider" aria-hidden="true"></span><button type="button" class="tk-btn tk-sm tk-icon" data-home-action="clear" aria-label="Clear selection" title="Clear selection (Esc)">${CLOSE}</button>`;
    if (bar.hidden || bar.dataset.markup !== markup) {
      this.selectionActions.close();
      const template = document.createElement("template");
      template.innerHTML = markup;
      reconcileChildren(bar, template.content);
      bar.dataset.markup = markup;
    }
    bar.hidden = false;
  }
  toggle(id) {
    this.selectionActions.close();
    this.canvas?.closeMenu();
    this.selected.has(id) ? this.selected.delete(id) : this.selected.add(id);
    this.syncSelection();
  }
  setSelection(next) {
    if (next.size === this.selected.size && [...next].every((id) => this.selected.has(id))) return;
    this.selectionActions.close();
    this.selected = next;
    this.syncSelection();
  }
  /** The board's selection language on Home: the corner circle, Shift/⌘/Ctrl-click,
   *  a marquee on empty space (mouse or pen), Escape. Selection never writes. */
  selectionGestures() {
    const page = document.querySelector("main");
    let suppressClick = false;
    const cards = () => [...page.querySelectorAll(".board-card[data-home-item]")];
    document.addEventListener("click", (e) => {
      if (suppressClick) {
        suppressClick = false;
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
      if (e.button !== 0 || e.altKey) return;
      const dot = e.target.closest("[data-home-select]");
      if (dot && page.contains(dot)) {
        e.preventDefault();
        this.toggle(dot.dataset.homeSelect);
        return;
      }
      // Shift-, ⌘- or Ctrl-click toggles a board; a plain click still opens it.
      if (!(e.shiftKey || e.metaKey || e.ctrlKey)) return;
      const card = e.target.closest("main .board-card[data-home-item]");
      if (!card || e.target.closest("input,textarea,select,[contenteditable],.board-actions")) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      this.toggle(card.dataset.homeItem);
    }, true);
    // macOS turns Ctrl-click into a context menu with no click; treat it the same.
    document.addEventListener("contextmenu", (e) => {
      if (!e.ctrlKey || e.button !== 0 || e.altKey || e.metaKey) return;
      const card = e.target.closest?.("main .board-card[data-home-item]");
      if (!card || e.target.closest("[data-home-select],input,textarea,select,[contenteditable],.board-actions")) return;
      e.preventDefault();
      this.toggle(card.dataset.homeItem);
    });
    // A modified press on a card must not start a text selection either.
    document.addEventListener("mousedown", (e) => {
      if ((e.shiftKey || e.metaKey || e.ctrlKey) && e.button === 0 && e.target.closest?.("main .board-card[data-home-item]")) e.preventDefault();
    });
    const draw = () => {
      const m = this.marquee;
      if (!m?.active) return;
      const x = m.last.x + scrollX, y = m.last.y + scrollY;
      const page = { left: Math.min(m.x, x), top: Math.min(m.y, y), right: Math.max(m.x, x), bottom: Math.max(m.y, y) };
      Object.assign(m.box.style, { left: `${page.left}px`, top: `${page.top}px`, width: `${page.right - page.left}px`, height: `${page.bottom - page.top}px` });
      const box = { left: page.left - scrollX, top: page.top - scrollY, right: page.right - scrollX, bottom: page.bottom - scrollY };
      const next = new Set(m.additive ? m.original : []);
      if (box.right > box.left && box.bottom > box.top)
        for (const card of cards()) {
          const r = (card.querySelector(".board-link, .place-body") || card).getBoundingClientRect();
          if (r.right > box.left && r.left < box.right && r.bottom > box.top && r.top < box.bottom) next.add(card.dataset.homeItem);
        }
      this.setSelection(next);
      const text = `${next.size} selected`;
      if (m.count.textContent !== text) m.count.textContent = text;
    };
    const finish = (cancelled) => {
      const m = this.marquee;
      if (!m) return;
      if (m.active && !cancelled) draw();
      this.marquee = null;
      removeEventListener("scroll", draw);
      m.box?.remove();
      document.documentElement.classList.remove("home-marquee-active");
      try { document.documentElement.releasePointerCapture(m.pointerId); } catch {}
      if (cancelled) this.setSelection(new Set(m.original));
      else if (!m.active && !m.additive) this.setSelection(new Set());
      if (m.active && !cancelled) suppressClick = true;
      this.syncSelection();
    };
    document.addEventListener("pointerdown", (e) => {
      suppressClick = false;
      if (this.marquee) { finish(true); return; }
      if (!this.active || e.button !== 0 || !e.isPrimary || !["mouse", "pen"].includes(e.pointerType) ||
          e.ctrlKey || e.metaKey || e.altKey || document.querySelector("dialog[open]")) return;
      const main = e.target.closest?.("main");
      if (!main || e.target.closest(NOT_EMPTY)) return;
      this.marquee = { pointerId: e.pointerId, start: { x: e.clientX, y: e.clientY }, last: { x: e.clientX, y: e.clientY },
        x: e.clientX + scrollX, y: e.clientY + scrollY, original: new Set(this.selected), additive: e.shiftKey, active: false };
    });
    document.addEventListener("selectstart", (e) => { if (this.marquee) e.preventDefault(); });
    document.addEventListener("pointermove", (e) => {
      const m = this.marquee;
      if (!m || m.pointerId !== e.pointerId) return;
      m.last = { x: e.clientX, y: e.clientY };
      if (!m.active) {
        if (Math.hypot(e.clientX - m.start.x, e.clientY - m.start.y) < 6) return;
        m.active = true;
        m.box = document.createElement("div");
        m.box.className = "home-marquee";
        m.box.innerHTML = '<span class="home-marquee-count" role="status"></span>';
        m.count = m.box.firstElementChild;
        document.body.append(m.box);
        document.documentElement.classList.add("home-marquee-active");
        getSelection()?.removeAllRanges();
        try { document.documentElement.setPointerCapture(e.pointerId); } catch {}
        addEventListener("scroll", draw, { passive: true });
      }
      draw();
    });
    document.addEventListener("pointerup", (e) => {
      if (this.marquee?.pointerId !== e.pointerId) return;
      this.marquee.last = { x: e.clientX, y: e.clientY };
      finish(false);
    });
    document.addEventListener("pointercancel", (e) => { if (this.marquee?.pointerId === e.pointerId) finish(true); });
    document.documentElement.addEventListener("lostpointercapture", (e) => { if (this.marquee?.active && this.marquee.pointerId === e.pointerId) finish(true); });
    addEventListener("blur", () => finish(true));
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || !this.marquee) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      finish(true);
    }, true);
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || !this.selected.size || e.defaultPrevented || e.isComposing ||
          document.querySelector("dialog[open]") || e.target.closest?.(FIELD)) return;
      e.preventDefault();
      this.selected.clear();
      this.syncSelection();
    });
  }
  legacyCard(b) {
    return `<article data-home-board="${esc(b.id)}" class="board-card board-card-legacy"><a class="board-link" href="/boards/${encodeURIComponent(b.id)}/"><div class="board-art" aria-hidden="true">${FALLBACK_ART}<span class="art-label">Legacy board · compare as before</span></div>${boardInfo(b)}</a><div class="board-actions"><button type="button" class="tk-btn tk-sm" data-convert-legacy>Convert to organize…</button></div></article>`;
  }
  create(opener) {
    const invoker = opener.classList.contains("empty-card") ? ".new-board.empty-card" : ".new-board:not(.empty-card)";
    newBoardDialog(this.client, {
      snapshot:this.workspace,
      opener: () => opener.isConnected ? opener : document.querySelector(invoker),
      refresh: () => this.refresh(),
    });
  }
  async bulk(type) {
    if(this.client.pendingWrites || this.canvas?.busy)return;
    const ids = [...this.selected];
    const source=structuredClone(this.workspace);
    try {
      if (type === "rename") return void this.rename(ids[0]);
      if (type === "clear") {
        this.selected.clear();
        this.syncSelection();
        return;
      }
      if (type === "move" || type === "reference") {
        await destinationDialog(this.client, {
          itemIds: ids,
          kind: type,
          refresh: async () => {
            this.selected.clear();
            await this.refresh();
          },
        });
        return;
      }
      if (type === "remove") {
        makeDialog(
          "Remove boards from home?",
          '<p>Remove these home placements. Their boards, items, references, notes and resource files remain intact. You can still reach them through existing links or references.</p><button type="submit" class="workspace-primary">Remove from home</button>',
          async () => {
            const homes = source.homeBoardIds.filter(
              (id) =>
                !ids.includes(
                  source.boards.find((b) => b.id === id)?.ownerItemId,
                ),
            );
            await this.client.structural("updateWorkspace", {
              patch: { homeBoardIds: homes },
            },source);
            this.selected.clear();
            await this.refresh();
          },
        );
        return;
      }
      makeDialog(
        this.archive
          ? "Restore these boards everywhere?"
          : "Archive these boards everywhere?",
        `<p>${this.archive ? "Restore these canonical board items on home and every board where they are referenced." : "Archive these canonical board items on home and every board where they are referenced. Their content and resource files remain intact."}</p><button type="submit" class="workspace-primary">${this.archive ? "Restore everywhere" : "Archive everywhere"}</button>`,
        async () => {
          const back = !!this.archive, one = ids.length === 1;
          // A box lets go of an archived card and closes the gap, which Undo could not put back.
          const boxed = !back && await this.inBox(ids).catch(() => true);
          await this.setArchived(ids, !back);
          this.selected.clear();
          await this.refresh();
          if (boxed) toast(one ? "Archived. It is under Archived boards." : `${ids.length} boards archived. They are under Archived boards.`, { seconds: 12 });
          else this.offerUndo(back ? "Boards restored everywhere." : one ? "Board archived." : `${ids.length} boards archived.`, ids, back);
        },
      );
    } catch (e) {
      showFailure(e);
    }
  }
  /** Whether one of these boards also lies as a card inside a box on some board. */
  async inBox(itemIds) {
    const { boards } = await this.client.get("/api/workspace?view=graph&covers=0");
    const holders = boards.filter((b) => b.placements.some((p) => itemIds.includes(p.itemId)));
    const full = await Promise.all(holders.map((b) => this.client.get(`/api/boards/${encodeURIComponent(b.id)}?changes=0`)));
    return full.some((b) => b.placements.some((p) => itemIds.includes(p.itemId) && containerMemberFor(b, { placementId: p.id })));
  }
  /** Archiving and restoring are about these boards alone: when other work was saved
   *  meanwhile, catch up and try again. */
  async setArchived(itemIds, archived) {
    for (let left = 5; ; left--) {
      const latest = await this.client.get("/api/workspace?view=home");
      try { return await this.client.structural("archiveItem", { itemIds, archived }, latest); }
      catch (e) { if (!e.conflict || left <= 1) throw e; }
    }
  }
  /** The button stays until Undo has worked, or the person goes on to something else. */
  offerUndo(message, itemIds, archived) {
    toast(message, { action: "Undo", stay: true, run: async () => {
      try { await this.setArchived(itemIds, archived); }
      catch { this.offerUndo("That did not work yet.", itemIds, archived); return; }
      toast(archived ? "Archived again." : itemIds.length === 1 ? "The board is back." : "The boards are back.");
      void this.refresh().catch(() => {});
    } });
  }
  /** The name on the card becomes a field; Enter saves it. */
  rename(itemId) {
    const card = document.querySelector(`main .board-card[data-home-item="${CSS.escape(itemId)}"]`), id = card?.dataset.homeBoard;
    const board = this.workspace.boards.find((b) => b.id === id), owner = this.workspace.items.find((i) => i.id === itemId);
    if (!board) return;
    this.renaming = true; this.selected.clear(); this.syncSelection();
    renameField(card.querySelector("h3"), board.title, {
      ...boardRenamer(this.client, { board, owner, refresh: () => this.refresh() }),
      done: () => { this.renaming = false; void this.drainLive(); },
    });
  }
}
