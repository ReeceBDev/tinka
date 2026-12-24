import {isMacPlatform} from './reader-keys.js';

// How many operations the server remembers, to answer a repeated request with its result.
const REMEMBERED = 64;

// Movement receipts are opaque server-authenticated inverses, scoped to one tab
// and workspace. Canonical item content/review never enters this client history.
export class MovementHistory {
  constructor(client, workspaceId, onChange = () => {}) {
    this.client = client;
    this.key = `tinka/${workspaceId}/movement-history`;
    this.onChange = onChange;
    this.state = {undo:[],redo:[],seen:[]};
    this.busy = false;
    this.patience = 1000;
    this.mac = isMacPlatform();
    try {
      const saved = JSON.parse(sessionStorage.getItem(this.key) || "null");
      this.state.seen = (Array.isArray(saved?.seen) ? saved.seen : []).filter(id=>typeof id === "string").slice(-100);
      for (const direction of ["undo","redo"])
        this.state[direction] = (Array.isArray(saved?.[direction]) ? saved[direction] : [])
          .filter(entry => entry && typeof entry.label === "string" && entry.history && typeof entry.history === "object")
          .slice(-50);
    } catch {}
    while (this.state.undo.length + this.state.redo.length > 50) this.state.undo.shift();
    client.onHistory = (history, operation) => this.record(history, operation);
  }
  label(direction) { return this.state[direction].at(-1)?.label || ""; }
  available(direction) { return !!this.state[direction].length && !this.busy; }
  changed() {
    // Keep a bounded history even for large selections and storage quotas.
    for (const direction of ["undo","redo"]) this.state[direction] = this.state[direction].slice(-50);
    while (this.state.undo.length + this.state.redo.length > 50) this.state.undo.shift();
    while (JSON.stringify(this.state).length > 2_000_000 && this.state.undo.length + this.state.redo.length > 1) {
      if (this.state.undo.length) this.state.undo.shift(); else this.state.redo.shift();
    }
    this.save();
    this.onChange();
  }
  save() { try { sessionStorage.setItem(this.key,JSON.stringify(this.state)); } catch {} }
  // Several writes made for one user action (a mixed Duplicate, a multi-edit) become
  // one entry: its receipts undo in reverse order and redo in the original order.
  async group(label, action) {
    const outer = !this.grouping;
    if (outer) this.grouping = [];
    try { return await action(); }
    finally {
      if (outer) {
        const receipts = this.grouping;
        this.grouping = null;
        if (receipts.length) {
          this.state.undo.push({history:receipts.length === 1 ? receipts[0] : receipts,label});
          this.state.redo = [];
          this.changed();
        }
      }
    }
  }
  record(history, {type,data}, operationId) {
    if (operationId && this.state.seen.includes(operationId)) return;
    if (operationId) this.state.seen = [...this.state.seen,operationId].slice(-100);
    if (this.grouping) { this.grouping.push(history); return; }
    const clipboardCount = (data.clipboard?.placements?.length || 0) + (data.clipboard?.decorations?.length || 0);
    const count = data.placementIds?.length || clipboardCount || data.files?.length || 1;
    const copied = (data.placementIds?.length || 0) + (data.decorationIds?.length || 0);
    const action = type === "duplicateOccurrences" ? (copied > 1 ? `Place ${copied} copies` : "Place a copy") : type === "reference" && data.featureOnParent ? (count > 1 ? `Show ${count} items on parent` : "Show item on parent") : type === "duplicate" ? (count > 1 ? `Duplicate ${count} items` : "Duplicate item") : type === "remove" ? (count > 1 ? `Remove ${count} items` : "Remove item") : type === "importFiles" ? (count > 1 ? `Import ${count} files` : "Import file") : type === "pastePlacements" ? (count > 1 ? `Paste ${count} items` : "Paste item") : type === "createDecoration" ? (data.decoration?.sticker ? "Add sticker" : data.decoration?.container ? "Add container" : data.decoration?.type === "line" ? "Add arrow" : data.decoration?.type === "text" ? "Add text" : "Add shape") :
      type === "removeDecoration" ? "Delete drawn element" : type === "updateBoard" ? "Edit drawn elements" :
      type === "groupOccurrences" ? "Group" : type === "ungroupOccurrences" ? "Ungroup" :
      type === "restackOccurrences" ? (data.to === "back" ? "Send to back" : "Bring to front") :
      type === "moveContainerMember" ? (data.containerId ? "Arrange in container" : "Remove from container") :
      type === "remove" && data.decorationIds?.length ? `Remove ${(data.placementIds?.length || 0) + data.decorationIds.length} items` :
      type === "updateDecoration" ? ("rotation" in (data.patch || {}) ? "Rotate sticker" : ["x","y","width","height","from","to"].some(key => key in (data.patch || {})) ? "Move or resize" : "text" in (data.patch || {}) ? "Edit text" : "Change style") : type === "arrangePlacements" ? "Arrange" : type === "updatePlacement" && ("width" in (data.patch || {}) || "height" in (data.patch || {}))
      ? "Resize item" : count > 1 ? `Move ${count} items` : "Move item";
    this.state.undo.push({history,label:action});
    this.state.redo = [];
    this.changed();
  }
  // While agents write, the workspace moves on between reading and saving. That is no
  // clash, so the same request goes out again for about a second.
  async restore(history, operationId) {
    const until = Date.now() + this.patience;
    for (;;) {
      try {
        return await this.client.writeRechecked("restoreMovement",{history},
          error => error.revision,{operationId,recordHistory:false,includeHistory:true});
      } catch (error) {
        if (error.code !== "WORKSPACE_REVISION_CHANGED" || Date.now() >= until) throw error;
        if (Number.isSafeInteger(error.revision)) this.client.revision = Math.max(this.client.revision,error.revision);
        await new Promise(resolve => setTimeout(resolve,10));
      }
    }
  }
  async replay(direction) {
    if (!this.available(direction) || this.client.pendingWrites) return null;
    const entry = this.state[direction].at(-1);
    const opposite = direction === "undo" ? "redo" : "undo";
    this.busy = true;
    this.onChange();
    try {
      // The server puts back only what the step changed, and refuses when somebody
      // changed the same thing since. A refused step (or part of a joined one) leaves
      // the list, or it would block every older step; without an answer it stays.
      // Both lists are saved after every part, so a reload in between loses nothing.
      const receipts = [entry.history].flat(), lists = this.state;
      let response, refused, failure, part = false;
      entry.step ||= crypto.randomUUID();
      while (receipts.length) {
        // The request keeps its ID until there is an answer. If the answer got lost, the
        // next try asks for that same undo and learns that it is done, with its way back.
        entry.sent ||= crypto.randomUUID();
        const from = this.client.revision;
        this.save();
        try {
          response = await this.restore(receipts.at(-1),entry.sent);
          if (response.history) {
            let back = lists[opposite].at(-1);
            if (back?.of !== entry.step) lists[opposite].push(back = {history:[],label:entry.label,of:entry.step});
            back.history = [back.history,response.history].flat();
          }
          part = true;
        } catch (error) {
          // `lost`: the revision when a request got no answer. An answer that it does not know
          // that request settles it, unless too much was saved since for it to remember.
          if (!error.rejected) entry.lost ??= from;
          else if (["UNDO_REFUSED","WORKSPACE_REVISION_CHANGED"].includes(error.code) &&
              Math.max(error.revision || 0,this.client.revision) - entry.lost <= REMEMBERED) delete entry.lost;
          if (error.code !== "UNDO_REFUSED") { failure = error; break; }
          refused ||= Object.assign(error,{unsure:entry.lost !== undefined});
        }
        receipts.pop();
        delete entry.sent;
        delete entry.lost;
        if (receipts.length) entry.history = [...receipts];
        else lists[direction] = lists[direction].filter(other => other !== entry);
      }
      for (const back of lists[opposite]) if (back.history.length === 1) back.history = back.history[0];
      this.changed();
      const done = direction === "undo" ? "undone" : "redone";
      const keys = direction === "undo" ? (this.mac ? "⌘Z" : "Ctrl+Z") : this.mac ? "⇧⌘Z" : "Ctrl+Shift+Z";
      if (failure) {
        if (["WORKSPACE_REVISION_CHANGED","WORKSPACE_BUSY"].includes(failure.code))
          failure.notice = `“${entry.label}” is ${part ? `${done} only in part so far` : `not ${done} yet`}, because something else was being saved. Try ${keys} again.`;
        throw failure;
      }
      if (refused) {
        const reason = /^(It|Somebody) /.test(refused.message) ? `, because ${refused.message[0].toLowerCase()}${refused.message.slice(1)}` : `. ${refused.message}`;
        // Asked before without an answer, and the server no longer remembers that request.
        const said = refused.unsure ? `The connection broke off, so it is not certain whether “${entry.label}” was ${done}. Look at the board.`
          : `“${entry.label}” was ${part ? `${done} only in part` : `not ${done}`}${reason}`;
        refused.notice = refused.message = said +
          (this.state[direction].length ? ` ${keys} again ${direction === "undo" ? "takes back the step before it" : "brings back the step after it"}.` : "");
        refused.refused = {label:entry.label,direction};
        refused.conflict = true; // refused for good, whatever the status
        throw refused;
      }
      return {label:entry.label,result:response.result};
    } finally {
      this.busy = false;
      this.onChange();
    }
  }
}
