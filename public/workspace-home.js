import {SelectionActionsMenu,MORE_SELECTION_ICON} from "./selection-actions.js";
import {HomeCanvas} from "./home-canvas.js";
import {watchChanges} from "./live.js";
import {newestBoardsFirst} from "./board-order.js";
import {reconcileChildren} from "./reconcile.js";
import {coverMarkup,observeCovers} from "./board-covers.js";
import {toDate,everyMinute} from "./relative-dates.js";
import {lastChanged,planAges,layoutAges,applyAges,ageTip,ageName,ageTagHTML,holds} from "./age-tags.js";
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
export const homeView = { sort: "updated", count: null };
const DAY = 24 * 60 * 60e3;
const msOf = (value) => toDate(value)?.getTime() ?? NaN;
const plural = (n, one, many = one + "s") => `${Number(n) || 0} ${Number(n) === 1 ? one : many}`;
/** When a board last changed. A legacy board outside the shared workspace only has its last save;
 *  a workspace board without a date could not be worked out, and shows none. */
export const boardChanged = (board) => board.changed || (!board.ownerItemId && toDate(board.updatedAt || board.createdAt) ? { at: board.updatedAt || board.createdAt, basis: "atMost" } : null);
export const SORT_LABELS = { updated: "last changed first", created: "newest created first", az: "by name" };
/** Display order only. Equal dates keep source order; missing or invalid dates follow dated boards. */
export function sortHomeBoards(list, sort = homeView.sort) {
  if (sort === "az")
    return [...list].sort((a, b) => String(a.title || "").localeCompare(String(b.title || ""), undefined, { sensitivity: "base", numeric: true }));
  return newestBoardsFirst(list, sort === "created" ? undefined : (b) => boardChanged(b)?.at);
}
/** Fill in every card's age tag. Grid cards keep their own cell, so only Canvas can crowd a tag. */
export function tagHomeBoards(boards, boxes = null) {
  const grid = document.getElementById("board-grid"), entries = boards.map((b) => ({ id: b.id, changed: boardChanged(b) }));
  const { tags, uniform, summary } = planAges(entries), byId = new Map(boards.map((b) => [b.id, b]));
  const cards = boards.map((b, i) => ({ id: b.id, ...(boxes?.[b.id] || { x: i * 1e5, y: 0, width: 260, height: 300 }) }));
  const layout = uniform && summary ? null : layoutAges(cards, tags, { fold: false });
  applyAges(grid, layout?.tags || new Map(), tags, (id) => ageTip(boardChanged(byId.get(id)), byId.get(id).createdAt), "home-board");
  for (const el of grid.querySelectorAll("[data-age-name]")) {
    const id = el.closest("[data-home-board]").dataset.homeBoard, name = ageName(boardChanged(byId.get(id) || {}), !!tags.get(id)?.newest);
    if (el.textContent !== name) el.textContent = name;
  }
  const said = document.getElementById("age-summary");
  const line = summary || (layout?.dated ? "" : lastChanged(boardChanged(newestBoardsFirst(boards, (b) => boardChanged(b)?.at)[0] || {})));
  if (said) { said.textContent = line ? ` · ${line.charAt(0).toLowerCase()}${line.slice(1)}` : ""; said.hidden = !line; }
}
export const FALLBACK_ART = '<div class="sheet"></div><div class="sheet second"><b>Room for an idea.</b></div>';
export const legacyCounts = (b) => [
  Number(b.conceptCount) ? plural(b.conceptCount, "experiment") : "No experiments yet",
  ...(b.buildingCount ? [`<span class="building">${Number(b.buildingCount)} taking shape</span>`] : []),
];
/** Title, New pill, description and what the board holds. Counts are trusted markup.
 *  The age tag on the card's edge is for the eye; the link's own name says the same. */
export function boardInfo(board, { description = "", counts = [] } = {}) {
  const created = msOf(board.createdAt);
  const fresh = Number.isFinite(created) && Date.now() - created < DAY;
  return `<div class="board-info"><div class="board-title-row"><h3 title="${esc(board.title)}">${esc(board.title)}</h3>${fresh ? '<span class="tk-new">New</span>' : ""}</div><p>${esc(description)}</p><div class="card-bottom"><span class="board-meta">${counts.filter(Boolean).join('<span class="board-sep" aria-hidden="true"> · </span>')}</span></div><span class="sr-only" data-age-name></span></div>${ageTagHTML}`;
}
const CHECK = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 8.5 2.6 2.6L12.2 5.4"/></svg>';
const CLOSE = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5.5 5.5 9 9m0-9-9 9"/></svg>';
// Places a marquee or an empty click must not start from.
const NOT_EMPTY = ".board-card,a,button,input,textarea,select,label,summary,[contenteditable],[role=dialog],[role=menu],[role=toolbar],dialog,.home-selection-bar";
const FIELD = "input,textarea,select,[contenteditable],[role=textbox],[role=dialog],[role=menu]";
const STAR = '<svg class="tk-glyph" viewBox="0 0 16 16" aria-hidden="true"><path d="m8 2.2 1.8 3.7 4 .6-2.9 2.8.7 4L8 11.4l-3.6 1.9.7-4-2.9-2.8 4-.6z"/></svg>';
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
    this.toolbar = document.createElement("section");
    this.toolbar.className = "workspace-toolbar workspace-home-toolbar";
    this.toolbar.setAttribute("aria-label", "Organize boards");
    this.toolbar.innerHTML =
      `<button type="button" class="tk-btn tk-sm" data-favorites aria-pressed="false">${STAR}Favorites</button><button type="button" class="tk-btn tk-sm" data-archive aria-pressed="false">Archive</button>`;
    document.querySelector(".shelf-heading").after(this.toolbar);
    this.toolbar.querySelector("[data-favorites]").onclick = (e) => {
      this.favorites = !this.favorites;
      e.currentTarget.setAttribute("aria-pressed", this.favorites);
      this.render();
    };
    this.toolbar.querySelector("[data-archive]").onclick = (e) => {
      this.archive = !this.archive;
      this.selected.clear();
      e.currentTarget.setAttribute("aria-pressed", this.archive);
      this.render();
    };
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
          entries:[{action:"reference",label:"Add reference…"},"separator",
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
    everyMinute(() => this.tagAges());
    this.selectionGestures();
    this.render();
    this.liveDirty=false;
    this.stopLive=watchChanges(this.config,{onChange:()=>{this.liveDirty=true;return this.drainLive();},onConnection:connected=>{if(!connected&&document.body.classList.contains("tinka-updating"))return;document.getElementById("connection").textContent=connected?"Live on this Mac":"Reconnecting";document.querySelector(".live")?.classList.toggle("offline",!connected);}});
    document.addEventListener("focusout",()=>queueMicrotask(()=>this.drainLive()));
    document.addEventListener("close",()=>this.drainLive(),true);
    return true;
  }
  async refresh() {
    const workspace = await this.client.get("/api/workspace?view=home");
    const catalog = (await this.client.get("/api/boards")).boards || [];
    // A read already in flight must not replace the facts under an open Arrange
    // menu or an active drag. Commit them only when that interaction finishes.
    if(this.canvas?.menu || this.canvas?.drag){this.liveDirty=true;return;}
    this.workspace = workspace;this.catalog = catalog;
    this.client.revision = workspace.revision;
    this.render();
  }
  async drainLive() {
    if(!this.liveDirty||this.liveRunning||this.canvas?.busy||this.canvas?.drag||this.canvas?.menu||this.client.pendingWrites||document.querySelector("dialog[open]"))return;
    this.liveRunning=true;
    try{while(this.liveDirty&&!this.canvas?.menu&&!this.canvas?.drag&&!document.querySelector("dialog[open]")){this.liveDirty=false;await this.refresh();}}
    catch{this.liveDirty=true;if(!document.body.classList.contains("tinka-updating"))document.getElementById("connection").textContent="Reconnecting";}
    finally{this.liveRunning=false;}
  }
  render() {
    const ws = this.workspace,
      items = new Map(ws.items.map((i) => [i.id, i]));
    const visible = ws.boards
      .filter((b) => ws.homeBoardIds.includes(b.id))
      .filter((b) => {
        const i = items.get(b.ownerItemId);
        return (
          i &&
          !i.deletedAt &&
          (this.archive ? !!i.archivedAt : !i.archivedAt) &&
          (!this.favorites || i.review?.star)
        );
      });
    const legacyAll = (this.catalog || []).filter(
      (b) => b.schemaVersion !== 2 && !this.archive && !this.favorites,
    );
    const boards = visible, legacy = legacyAll;
    this.shown = [...boards, ...legacy];
    homeView.count?.(this.shown.length);
    // Selection never outlives a board's place on this Home view.
    const present = new Set(visible.map((b) => b.ownerItemId));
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
          const counts = [
            holds(b.itemCount, b.drawnCount),
            ...(b.roundCount ? [`${plural(b.roundCount, "prior round")}`] : []),
          ];
          return `<article data-home-board="${esc(b.id)}" data-home-item="${esc(i.id)}" class="board-card${selected ? " workspace-home-selected" : ""}"><button type="button" class="home-select-dot" data-home-select="${esc(i.id)}" aria-label="${selected ? "Deselect" : "Select"} ${esc(b.title)}" aria-pressed="${selected}">${CHECK}</button><a class="board-link" href="/boards/${encodeURIComponent(b.id)}/"><div class="board-art" aria-hidden="true">${art}</div>${boardInfo(b, { description: b.description || i.description || "A place to gather what you make.", counts })}</a></article>`;
        })
        .join("") +
      ('<button class="new-board empty-card" type="button"><span class="plus" aria-hidden="true">+</span><strong>New board</strong><small>A place for the next idea.</small></button>');
    const grid = document.getElementById("board-grid"), template = document.createElement("template");
    template.innerHTML = markup;
    reconcileChildren(grid,template.content);
    this.coverObserver = observeCovers(grid,this.coverObserver);
    document.getElementById("shelf-status").textContent =
      boards.length + (boards.length === 1 ? " board" : " boards") + " · shared items, project-owned files";
    document.getElementById("connection").textContent = "Live on this Mac";
    document
      .querySelectorAll("[data-convert-legacy]")
      .forEach((b) => (b.onclick = () => enableOrganization(this.config)));
    this.canvas?.render();
    this.syncSelection();
  }
  tagAges() { tagHomeBoards(this.shown || [], this.canvas?.mode === "canvas" ? this.canvas.positions : null); }
  /** Card state and the floating bar, without rebuilding the grid. */
  syncSelection() {
    for (const card of document.querySelectorAll("#board-grid .board-card[data-home-item]")) {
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
      if (hadFocus) document.querySelector("#board-grid .board-link")?.focus({ preventScroll: true });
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
    const grid = document.getElementById("board-grid");
    let suppressClick = false;
    const cards = () => [...grid.querySelectorAll(".board-card[data-home-item]")];
    document.addEventListener("click", (e) => {
      if (suppressClick) {
        suppressClick = false;
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
      if (e.button !== 0 || e.altKey) return;
      const dot = e.target.closest("[data-home-select]");
      if (dot && grid.contains(dot)) {
        e.preventDefault();
        this.toggle(dot.dataset.homeSelect);
        return;
      }
      // Shift-, ⌘- or Ctrl-click toggles a board; a plain click still opens it.
      if (!(e.shiftKey || e.metaKey || e.ctrlKey)) return;
      const card = e.target.closest("#board-grid .board-card[data-home-item]");
      if (!card || e.target.closest("input,textarea,select,[contenteditable],.board-actions")) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      this.toggle(card.dataset.homeItem);
    }, true);
    // macOS turns Ctrl-click into a context menu with no click; treat it the same.
    document.addEventListener("contextmenu", (e) => {
      if (!e.ctrlKey || e.button !== 0 || e.altKey || e.metaKey) return;
      const card = e.target.closest?.("#board-grid .board-card[data-home-item]");
      if (!card || e.target.closest("[data-home-select],input,textarea,select,[contenteditable],.board-actions")) return;
      e.preventDefault();
      this.toggle(card.dataset.homeItem);
    });
    // A modified press on a card must not start a text selection either.
    document.addEventListener("mousedown", (e) => {
      if ((e.shiftKey || e.metaKey || e.ctrlKey) && e.button === 0 && e.target.closest?.("#board-grid .board-card[data-home-item]")) e.preventDefault();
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
          const r = (card.querySelector(".board-link") || card).getBoundingClientRect();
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
    return `<article data-home-board="${esc(b.id)}" class="board-card board-card-legacy"><a class="board-link" href="/boards/${encodeURIComponent(b.id)}/"><div class="board-art" aria-hidden="true">${FALLBACK_ART}<span class="art-label">Legacy board · compare as before</span></div>${boardInfo(b, { description: b.description || "Existing rounds, revisions and feedback remain available.", counts: legacyCounts(b) })}</a><div class="board-actions"><button type="button" class="tk-btn tk-sm" data-convert-legacy>Convert to organize…</button></div></article>`;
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
          await this.client.structural("archiveItem", {
            itemIds: ids,
            archived: !this.archive,
          },source);
          this.selected.clear();
          await this.refresh();
          toast(
            this.archive
              ? "Boards restored everywhere."
              : "Boards archived everywhere. Open Archive to restore.",
          );
        },
      );
    } catch (e) {
      showFailure(e);
    }
  }
}
