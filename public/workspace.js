import {swapFetch} from './update-hold.js';
import {structuralBaseline} from './structural-guard.js';
import {bindForm,restoreFocus,commitShortcutLabel} from './interaction.js';
import {TypedWords,whileTyping} from './typed-words.js';
// Small shared primitives for graph workspaces; the legacy board stays independent.
export const escape = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
export function resourceURL(ref) {
  if (
    !ref?.rootId ||
    !ref.path ||
    ref.path.split("/").some((p) => !p || p.startsWith(".") || /[\\\0]/.test(p))
  )
    return null;
  return `/resources/${encodeURIComponent(ref.rootId)}/${ref.path.split("/").map(encodeURIComponent).join("/")}`;
}
export function remoteURL(value) {
  try {
    const u = new URL(value);
    return ["http:", "https:"].includes(u.protocol) &&
      !u.username &&
      !u.password
      ? u.href
      : null;
  } catch {
    return null;
  }
}
export function contentURL(item, revision) {
  const c =
    revision?.content ||
    (revision?.resource || revision?.url ? revision : item.content);
  return remoteURL(c?.url) || resourceURL(c?.resource);
}
// Baselines are copied from the data the editor actually displayed, never the
// client's mutable workspace revision. Absent and null are deliberately distinct.
export function fieldFact(kind, scope, record, field) {
  const present = Object.hasOwn(record || {}, field);
  return {kind, ...scope, field, present, ...(present ? {value:structuredClone(record[field])} : {})};
}
export function reviewFacts(itemId, review, fields) {
  return fields.map(field => ({kind:'itemField',itemId,field:`review.${field}`,present:true,
    value:field === 'note' ? review?.note || '' : !!review?.star}));
}
export function commentFacts(thread, message, fields) {
  return fields.map(field => {
    const scope={threadId:thread.id,...(message && message.id !== thread.id ? {messageId:message.id} : {})};
    if(field==='status')return {kind:'commentField',...scope,field,present:true,value:thread.status || (thread.resolved?'resolved':'open')};
    if(field==='to')return {kind:'commentField',...scope,field,present:true,value:structuredClone(thread.to || null)};
    if(field==='refs')return {kind:'commentField',...scope,field,present:true,value:(message?.refs || []).map(({exists,state,currentLabel,...ref})=>structuredClone(ref))};
    return fieldFact('commentField',scope,message || thread,field);
  });
}
export class WorkspaceClient {
  constructor(config, revision = 0, {readOnly=false} = {}) {
    this.config = config;
    this.revision = revision;
    this.readOnly = readOnly;
    this.queue = Promise.resolve();
    this.pendingWrites = 0;
    this.guardedAttempts = new Map();
  }
  async get(url) {
    const r = await fetch(url, { cache: "no-store" });
    const d = await r.json();
    if (!r.ok) throw Object.assign(new Error(d.error || `Request failed (${r.status})`), {status:r.status});
    return d;
  }
  importFiles(files, metadata, signal, source) {
    if(this.readOnly)return Promise.reject(new Error("This board view is read-only."));
    const operationId = crypto.randomUUID();
    metadata=structuredClone(metadata);
    const captured=this.captureStructural('importFiles',{targetBoardId:metadata.targetBoardId},source);
    let guarded=captured.baseline ? {type:'guardedImport',baseline:captured.baseline} : {expectedRevision:captured.revision};
    if(captured.baseline&&new TextEncoder().encode(JSON.stringify({...metadata,...guarded,operationId})).length>15000)guarded={expectedRevision:captured.revision};
    if(!captured.baseline&&!Number.isSafeInteger(captured.revision))return Promise.reject(new Error('This import has no displayed baseline. Reload its board before trying again.'));
    this.pendingWrites++;
    this.onState?.();
    const pending = this.queue.catch(()=>{}).then(async()=>{
      const body = new FormData();
      body.append("metadata",JSON.stringify({...metadata,...guarded,operationId}));
      for (const file of files) body.append("files",file,file.name || "Pasted image");
      const response = await swapFetch("/api/imports",{method:"POST",headers:{"x-tinka-workspace":this.config.workspaceId},body,signal},{workspaceId:this.config.workspaceId});
      const data = await response.json();
      if (!response.ok) {
        const error = new Error(data.error || `Import failed (${response.status}).`);
        error.conflict = response.status === 409;
        error.rejected = true;
        throw error;
      }
      this.revision = data.revision;
      if (data.history) this.onHistory?.(data.history,{type:"importFiles",data:{files}});
      return data.result;
    }).finally(()=>{this.pendingWrites--;this.onState?.();this.onSettled?.();});
    this.queue = pending;
    return pending;
  }
  write(type, data = {}, {recordHistory = true,includeHistory = false,operationId = crypto.randomUUID(),expectedRevision} = {}) {
    if(this.readOnly)return Promise.reject(new Error("This board view is read-only."));
    this.pendingWrites++;
    this.onState?.();
    const pending = this.queue
      .catch(() => {})
      .then(async () => {
        const appendOnly=expectedRevision===undefined&&['addComment','replyComment','addHighlight'].includes(type);
        let d;
        for(let attempt=0;attempt<2;attempt++) {
          const r = await swapFetch("/api/operations", {
            method: "POST",
            headers: {"Content-Type":"application/json","x-tinka-workspace":this.config.workspaceId},
            body: JSON.stringify({type,...data,...(type === 'guarded' ? {} : {expectedRevision:expectedRevision??this.revision}),operationId}),
          }, {workspaceId:this.config.workspaceId});
          d = await r.json();
          if(r.ok)break;
          const revisionOnly=r.status===409&&d.code==='WORKSPACE_REVISION_CHANGED'&&Number.isSafeInteger(d.revision)&&d.revision>=0;
          if(appendOnly&&revisionOnly&&attempt===0) {
            // The server checked identity and reports a revision-only rejection
            // before touching any target. Retain the payload/retry ID and mounted UI.
            this.revision=Math.max(this.revision,d.revision);continue;
          }
          const e=new Error(appendOnly&&revisionOnly
            ? 'Work changed again while posting. Your draft is retained; try Post again.'
            : type === 'guarded'
              ? d.code === 'GUARDED_PRECONDITION_CHANGED' ? data.baseline?.version===2 ? 'This arrangement or one of its targets changed elsewhere. Review the latest board before trying again.' : 'This field changed elsewhere. Your draft is retained. Review the latest value before saving again.' : d.error || `Change failed (${r.status})`
              : revisionOnly&&!appendOnly
              ? 'This workspace changed elsewhere. Reload the board, review the latest version, then retry your change.'
              : d.error||`Change failed (${r.status})`);
          e.conflict=r.status===409;e.rejected=r.status>=400&&r.status<500;e.code=d.code;e.revision=d.revision;throw e;
        }
        this.revision = Math.max(this.revision,d.revision);
        const historyOperation=type==='guarded' ? {type:data.operation.type,data:data.operation} : {type,data};
        if (d.history && recordHistory && historyOperation.type !== "restoreMovement") this.onHistory?.(d.history,historyOperation);
        return includeHistory ? {result:d.result || d,history:d.history || null,replayed:!!d.replayed} : d.result || d;
      }).finally(() => { this.pendingWrites--; this.onState?.();this.onSettled?.(); });
    this.queue = pending;
    return pending;
  }
  guarded(type, data, facts, {operationId, ...options} = {}) {
    // Freeze before queueing: another local write or refresh cannot authorize a
    // stale form. A server without this contract must reject, never downgrade.
    const operation = structuredClone({type,...data});
    const baseline = {version:1,facts:structuredClone(facts)};
    const key=JSON.stringify({operation,baseline});
    operationId ||= this.guardedAttempts.get(key) || crypto.randomUUID();
    this.guardedAttempts.set(key,operationId);
    if(this.guardedAttempts.size>64)this.guardedAttempts.delete(this.guardedAttempts.keys().next().value);
    return this.write('guarded',{operation,baseline},{...options,operationId}).then(result=>{this.guardedAttempts.delete(key);return result;});
  }
  captureStructural(type,data,source) {
    const baseline=source?.baseline || structuralBaseline({type,...data},source);
    return structuredClone({...(baseline?{baseline}:{}),revision:source?.revision});
  }
  structural(type, data, source, options = {}) {
    // Capture before joining the queue: a newer unrelated acknowledgement never
    // gives an older gesture or dialog permission to replace its target.
    const operation = structuredClone({type,...data});
    const snapshot = source;
    const bytes=value=>new TextEncoder().encode(JSON.stringify(value)).length;
    if(bytes({type,...data,operationId:options.operationId || '00000000-0000-0000-0000-000000000000',expectedRevision:snapshot?.revision})>900000)
      return Promise.reject(new Error('This action is too large to save at once. Choose a smaller selection; nothing was changed.'));
    let baseline = snapshot?.baseline || structuralBaseline(operation,snapshot);
    // Decide before dispatch. A guard conflict never triggers a weaker retry.
    if(baseline&&bytes({type:'guarded',operationId:options.operationId || '00000000-0000-0000-0000-000000000000',operation,baseline})>900000)baseline=null;
    if (!baseline) {
      if (!Number.isSafeInteger(snapshot?.revision) || snapshot.revision < 0)
        return Promise.reject(new Error('This action has no displayed baseline. Reload its board before trying again.'));
      return this.write(type,operation,{...options,expectedRevision:snapshot.revision});
    }
    const key=JSON.stringify({operation,baseline});
    const operationId=options.operationId || this.guardedAttempts.get(key) || crypto.randomUUID();
    this.guardedAttempts.set(key,operationId);
    if(this.guardedAttempts.size>64)this.guardedAttempts.delete(this.guardedAttempts.keys().next().value);
    return this.write('guarded',{operation,baseline},{...options,operationId})
      .then(result=>{this.guardedAttempts.delete(key);return result;});
  }
  // Another writer advancing the workspace revision is not an arrangement
  // conflict. After a revision-only rejection, recheck(error) confirms that every
  // target still has the state the action started from and returns the revision
  // to retry at; the same operation and operationId are then submitted once more.
  // Any other result keeps the rejection, its visible rollback and reconcile.
  async writeRechecked(type, data, recheck, options = {}) {
    const operationId = options.operationId || crypto.randomUUID();
    try { return await this.write(type, data, {...options, operationId}); }
    catch (error) {
      if (error.code !== "WORKSPACE_REVISION_CHANGED") throw error;
      const revision = await Promise.resolve().then(() => recheck(error)).catch(() => null);
      if (!Number.isSafeInteger(revision) || revision < 0) throw error;
      this.revision = Math.max(this.revision, revision);
      return this.write(type, data, {...options, operationId});
    }
  }
}
/** `action` adds one button to the notice; `run` is what it does. */
// stay: the notice waits until the person goes on to something else, and only then runs out.
export function toast(message, {action, run, seconds = action ? 12 : 6, stay = false} = {}) {
  let node = document.getElementById("workspace-toast");
  if (!node) {
    node = document.createElement("div");
    node.id = "workspace-toast";
    node.className = "workspace-toast";
    node.setAttribute("role", "status");
    document.body.append(node);
  }
  // In front of whatever is open. An opened Tinka is a modal dialog, which makes everything outside
  // it unusable, so there the notice belongs to it; closing takes it back to the board.
  const reader = document.getElementById("reader-dialog"), home = reader?.open ? reader : document.body;
  if (node.parentElement !== home) home.append(node);
  if (home === reader) reader.addEventListener("close", () => {
    if (node.parentElement === reader) { document.body.append(node); if (!node.hidden) node.showPopover?.(); }
  }, {once:true});
  node.popover = "manual";
  if (node.matches(":popover-open")) node.hidePopover();
  node.textContent = message;
  if (action) {
    const button = Object.assign(document.createElement("button"), {type:"button", textContent:action});
    button.onclick = () => { node.hidden = true; run(); };
    node.append(" ", button);
  }
  node.hidden = false;
  node.showPopover?.();
  clearTimeout(node.timer);
  node.goOn?.abort();
  const runOut = () => { node.timer = setTimeout(() => { node.hidden = true; }, seconds * 1000); };
  if (!stay) { runOut(); return; }
  const {signal} = node.goOn = new AbortController();
  for (const type of ["pointerdown", "keydown"]) addEventListener(type, event => {
    if (node.contains(event.target)) return;
    node.goOn.abort(); runOut();
  }, {capture:true, signal});
}
export function showFailure(error) {
  const d = makeDialog(
    "Change not saved",
    `<p role="alert">${escape(error.message)}</p>${error.conflict ? '<button type="button" data-reload>Reload latest</button>' : ""}`,
  );
  d.querySelector("[data-reload]")?.addEventListener("click", () =>
    location.reload(),
  );
}
export function bindBackdropDismiss(dialog, dismiss = () => dialog.close()) {
  const outside = event => {
    if (event.target !== dialog) return false;
    // A notice lies in front of the dialog but cannot be pressed there; that is no press beside it.
    const notice = document.querySelector("#workspace-toast:popover-open")?.getBoundingClientRect();
    if (notice && event.clientX >= notice.left && event.clientX < notice.right && event.clientY >= notice.top && event.clientY < notice.bottom) return false;
    const {left,right,top,bottom} = dialog.getBoundingClientRect();
    return event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom;
  };
  let press, backdropClick = false;
  dialog.addEventListener("pointerdown", event => {
    backdropClick = false;
    press = event.isPrimary && event.button === 0 && outside(event)
      ? {id:event.pointerId, x:event.clientX, y:event.clientY} : null;
  });
  dialog.addEventListener("pointerup", event => {
    backdropClick = press?.id === event.pointerId && outside(event) &&
      Math.hypot(event.clientX - press.x, event.clientY - press.y) < 6;
    press = null;
  });
  dialog.addEventListener("pointercancel", () => { press = null; backdropClick = false; });
  dialog.addEventListener("click", event => {
    if (backdropClick && outside(event)) dismiss();
    backdropClick = false;
  });
}
const dialogWords = new Map();
export function dialogTypedWords(workspaceId) {
  if (!dialogWords.has(workspaceId)) dialogWords.set(workspaceId, new TypedWords(workspaceId, "dialogs"));
  return dialogWords.get(workspaceId);
}
// What was typed into a dialog's fields, compared with what it opened with.
function keepFields(form, status, {workspaceId, id, name, ...about}) {
  const typed = dialogTypedWords(workspaceId);
  const read = () => Object.fromEntries([...new Set([...form.elements].filter(field => field.name && !field.readOnly &&
    /^(textarea|text|url|radio)$/.test(field.type)).map(field => field.name))].map(field => [field, form.elements[field].value]));
  const base = read();
  let touched = false, done = false, shown = false;
  const write = () => {
    if (done) return;
    const values = Object.entries(read()).filter(([field, value]) => value !== base[field]);
    if (values.length) typed.put(id, {...about, name, values:Object.fromEntries(values), base:Object.fromEntries(values.map(([field]) => [field, base[field]]))});
    else typed.drop(id);
  };
  const typing = whileTyping(write), changed = event => { if (event.isTrusted) touched = true; typing.soon(); };
  const set = (field, value) => {
    const target = form.elements[field]; if (!target || target.value === value) return;
    target.value = value;
    (target.length && !target.type ? [...target].find(option => option.checked) : target)?.dispatchEvent(new Event("change", {bubbles:true}));
  };
  const show = entry => {
    if (done || touched || shown || !entry?.values) return false;
    shown = true;
    for (const [field, value] of Object.entries(entry.values)) set(field, value);
    const note = document.createElement("div"); note.className = "workspace-kept"; note.setAttribute("role", "status");
    const line = document.createElement("p"); line.textContent = "Your words from last time are back. ";
    const clear = Object.assign(document.createElement("button"), {type:"button", textContent:"Start over"});
    clear.onclick = () => { for (const field of Object.keys(entry.values)) set(field, base[field]); typing.now(); note.remove(); form.querySelector("[autofocus]")?.focus(); };
    line.append(clear); note.append(line);
    for (const [field, before] of Object.entries(entry.base || {})) {
      if (!(field in base) || before === base[field]) continue;
      const other = document.createElement("p"); other.textContent = `Changed elsewhere since. The saved ${field} is now: “${base[field]}”`; note.append(other);
    }
    form.querySelector("h2").after(note); write();
    return true;
  };
  form.addEventListener("input", changed); form.addEventListener("change", changed);
  window.addEventListener("pagehide", typing.now);
  // The newest words for this dialog; older ones wait for the next time it opens.
  if (!show(typed.get(id))) {
    const take = (other, entry) => other === id && show(entry);
    typed.claimLeft(take); typed.claim(take);
  }
  return {finish(saved) {
    typing.stop(); window.removeEventListener("pagehide", typing.now);
    if (saved) typed.drop(id);
    else { write(); const entry = typed.get(id); if (entry) typed.put(id, {...entry, closed:true}); }
    done = true;
  }};
}
export function makeDialog(title, body, onSubmit, {
  opener = document.activeElement, compact = false, shortcutHint, onDismiss, keep,
} = {}) {
  const d = document.createElement("dialog");
  const titleId = "workspace-dialog-" + crypto.randomUUID();
  d.className = "workspace-dialog";
  d.classList.toggle("workspace-dialog-compact", compact);
  d.setAttribute("aria-labelledby", titleId);
  d.innerHTML = `<form><button class="workspace-close" type="button" aria-label="Close dialog">×</button><h2 id="${titleId}">${escape(title)}</h2>${body}<p class="workspace-form-status" role="status"></p></form>`;
  document.body.append(d);
  const form = d.querySelector("form"), status = d.querySelector(".workspace-form-status");
  const submit = onSubmit && form.querySelector('[type="submit"]');
  if (submit) {
    const hint = document.createElement("small");
    hint.className = "workspace-submit-hint";
    hint.textContent = shortcutHint || `${commitShortcutLabel()} to confirm`;
    submit.setAttribute("aria-keyshortcuts", "Meta+Enter Control+Enter");
    if (submit.parentElement === form) {
      const footer = document.createElement("footer");
      footer.className = "workspace-dialog-actions";
      status.after(footer);
      footer.append(hint, submit);
    } else {
      // A custom form can place its own action row.
      status.before(hint);
    }
  }
  // `keep` ({workspaceId, id, title}) holds what is typed until it is saved or cleared; closing keeps it.
  const kept = keep && keepFields(form, status, {name:title, ...keep});
  let closed = false, controller;
  const finish = (saved = false) => {
    if (closed) return;
    closed = true;
    kept?.finish(saved);
    if (!saved) onDismiss?.(form);
    controller?.destroy();
    d.close();
    d.remove();
    restoreFocus(opener);
  };
  const dismiss = () => { if (!controller?.pending) finish(); };
  d.querySelector(".workspace-close").onclick = dismiss;
  d.addEventListener("cancel", event => { event.preventDefault(); dismiss(); });
  d.addEventListener("close", () => finish());
  // The backdrop's events target the dialog itself. Check both ends of the
  // pointer gesture so releasing a click or text selection outside stays safe.
  bindBackdropDismiss(d, dismiss);
  controller = bindForm(form, {
    submit: async data => { await onSubmit?.(data, d); },
    onSuccess: () => finish(true),
    onError: error => {
      status.textContent = error.message; status.setAttribute("role", "alert");
      if (error.conflict && !d.querySelector("[data-reload]")) {
        const button = document.createElement("button"); button.type = "button";
        button.dataset.reload = ""; button.textContent = "Reload latest"; button.onclick = () => location.reload(); status.after(button);
      }
    },
  });
  d.showModal();
  return d;
}
// A retried creation reuses its operation ID while the name stays the same.
const boardDrafts = new WeakMap();
export function newBoardDialog(client, {parentBoardId, opener, refresh, snapshot}) {
  const source = structuredClone(snapshot || {revision:client.revision});
  const draft = boardDrafts.get(client) || {};
  boardDrafts.set(client, draft);
  return makeDialog("New board",
    `<label>Board name<input name="title" required maxlength="1000" autocomplete="off" autofocus></label><button type="submit" class="workspace-primary">Create board</button>`,
    async data => {
      const title = data.get("title").trim();
      if (!title) throw new Error("Enter a name for this board.");
      if (draft.attempt?.title !== title) draft.attempt = {title, id:crypto.randomUUID()};
      await client.structural("createBoard", {title, ...(parentBoardId ? {parentBoardId} : {})}, source, {operationId:draft.attempt.id});
      boardDrafts.delete(client);
      try {
        await refresh();
        toast("Board created.");
      } catch {
        toast("Board created. Reload to see it.");
      }
    }, {
      opener, compact:true, shortcutHint:"Enter to create",
      keep:{workspaceId:client.config.workspaceId, id:`new-board:${parentBoardId || "home"}`},
    });
}
export async function enableOrganization(config) {
  makeDialog(
    "Enable flexible boards?",
    '<p>Convert the existing board metadata to stable items and placements. Existing board files, prior rounds, revisions, stars and notes remain in place. New organization changes live beside your project data.</p><p>This is an explicit workspace conversion. Resource files are not moved or deleted.</p><button type="submit" class="workspace-primary">Enable organization</button>',
    async () => {
      const r = await fetch("/api/workspace/migrate", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-tinka-workspace": config.workspaceId,
        },
        body: JSON.stringify({ dryRun: false }),
      });
      const data = await r.json();
      if (!r.ok)
        throw new Error(data.error || "Could not enable organization.");
      location.reload();
    },
  );
}
function boardChoices(choices, current) {
  return `<fieldset class="workspace-board-choices"><legend class="sr-only">Destination</legend>${choices.map(({id,title}) =>
    `<label><input type="radio" name="target" value="${escape(id)}"${id === current ? " checked" : ""} required><span>${escape(title)}</span></label>`).join("")}</fieldset>`;
}
export async function destinationDialog(
  client,
  { sourceBoardId, placementIds, itemIds, kind = "move", refresh },
) {
  const [ws,displayedSource]=await Promise.all([
    client.get("/api/workspace?view=graph&covers=0"),
    sourceBoardId ? client.get(`/api/boards/${encodeURIComponent(sourceBoardId)}`) : null,
  ]);
  const guardSource=structuredClone({...ws,
    boards:ws.boards.map(board=>board.id===displayedSource?.id?displayedSource:board),
    items:{...Object.fromEntries(ws.items.map(item=>[item.id,item])),...displayedSource?.items}});
  const source = ws.boards.find((b) => b.id === sourceBoardId),
    selectedItems =
      itemIds ||
      source?.placements
        .filter((p) => placementIds?.includes(p.id))
        .map((p) => p.itemId) ||
      [];
  const forbidden = new Set(),
    byItem = new Map(ws.items.map((i) => [i.id, i])),
    byBoard = new Map(ws.boards.map((b) => [b.id, b]));
  const visit = (id) => {
    const pending=[id];
    while(pending.length){const current=pending.pop();if(!current||forbidden.has(current))continue;forbidden.add(current);for(const p of byBoard.get(current)?.placements||[])if(!p.removedAt&&!p.deletedAt)pending.push(byItem.get(p.itemId)?.childBoardId);}
  };
  for (const id of selectedItems) visit(byItem.get(id)?.childBoardId);
  const boards = ws.boards.filter(
    (b) =>
      b.id !== sourceBoardId &&
      !forbidden.has(b.id) &&
      !byItem.get(b.ownerItemId)?.deletedAt &&
      !byItem.get(b.ownerItemId)?.archivedAt,
  );
  const isMove = kind === "move";
  const newBoard = "@new", home = "@home";
  const choices = [...boards, ...(itemIds ? [{id:home,title:"Home"}] : []), {id:newBoard,title:"New board…"}];
  const current = choices.length === 1 ? newBoard : null;
  const dialog = makeDialog(
    isMove ? "Move to a board" : "Add a reference",
    `<p>${isMove ? "Choose where the selected items should move." : "Choose where the same items should also appear."}</p>${boardChoices(choices, current)}<label data-new-title${current ? "" : " hidden"}>New board name<input name="title" maxlength="1000"${current ? " required" : ""}></label><button class="workspace-primary" type="submit">${isMove ? "Move items" : "Add references"}</button>`,
    async (f) => {
      const target = f.get("target");
      if (target === newBoard && !f.get("title").trim())
        throw new Error("Name the new board.");
      await client.structural(kind, {
        ...(sourceBoardId ? { sourceBoardId } : {}),
        ...(placementIds ? { placementIds } : { itemIds }),
        ...(target === newBoard
          ? { newBoard: { title: f.get("title").trim() } }
          : target === home
            ? {}
            : { targetBoardId: target }),
      }, guardSource);
      await refresh();
      toast(
        isMove
          ? "Items moved. Resource files remain in place."
          : "References added. Original placements remain.",
      );
    },
  );
  const title = dialog.querySelector("[data-new-title]");
  dialog.querySelector(".workspace-board-choices").addEventListener("change", event => {
    title.hidden = event.target.value !== newBoard;
    title.querySelector("input").required = !title.hidden;
  });
  return dialog;
}

export async function featureOnParentDialog(client, {sourceBoardId, placementIds, refresh}) {
  const ws = await client.get('/api/workspace?view=graph&covers=0');
  const source = ws.boards.find(board => board.id === sourceBoardId);
  const owners = new Map(ws.items.map(item => [item.id,item]));
  const parents = source ? ws.boards.filter(board => board.id !== sourceBoardId &&
    !owners.get(board.ownerItemId)?.deletedAt && !owners.get(board.ownerItemId)?.archivedAt &&
    board.placements.some(p => !p.removedAt && !p.deletedAt && !p.archivedAt && p.itemId === source.ownerItemId)) : [];
  if (!parents.length) {
    makeDialog('No parent board', '<p>This board is not currently placed on another board. Add it to a parent before featuring its work there.</p>');
    return;
  }
  const from = new URLSearchParams(location.search).get('from');
  const current = parents.find(board => board.id === from)?.id || parents[0].id;
  const displayedSource=await client.get(`/api/boards/${encodeURIComponent(sourceBoardId)}`);
  const parentReads=new Map();
  const readParent=id=>{
    if(!parentReads.has(id))parentReads.set(id,client.get(`/api/boards/${encodeURIComponent(id)}`));
    return parentReads.get(id);
  };
  readParent(current).catch(()=>{});
  let attempt = null;
  const dialog = makeDialog('Show on parent board',
    `<p>Place the same items beside this board on a parent.</p>${boardChoices(parents, current)}<button class="workspace-primary" type="submit">Show on parent</button>`,
    async (_form, currentDialog) => {
      const choices = currentDialog.querySelector('.workspace-board-choices');
      const targetBoardId = choices.querySelector('[name=target]:checked').value;
      if (!attempt || attempt.targetBoardId !== targetBoardId) attempt = {targetBoardId,operationId:crypto.randomUUID()};
      try {
        const parent=await readParent(targetBoardId);
        const source={...ws,boards:[...ws.boards.filter(b=>b.id!==sourceBoardId&&b.id!==targetBoardId),displayedSource,parent],items:{...Object.fromEntries(ws.items.map(i=>[i.id,i])),...displayedSource.items,...parent.items}};
        await client.structural('reference',{sourceBoardId,placementIds,targetBoardId,featureOnParent:true},source,{operationId:attempt.operationId});
      } catch (error) {
        if (!error.rejected) {
          choices.disabled = true;
          throw new Error('Could not confirm the save. Try again for this same parent to check the result.');
        }
        choices.disabled = false;
        attempt = null;
        throw error;
      }
      try {
        await refresh();
        toast('Work added to the parent board. Original placements remain here.');
      } catch {
        toast('Work was added to the parent. Reload this board to see the latest state.');
      }
    });
  dialog.querySelector('.workspace-board-choices').addEventListener('change',event=>{readParent(event.target.value).catch(()=>{});});
  return dialog;
}
const itemStatuses = [
  ["draft", "Draft"], ["reserved", "Reserved"], ["building", "Taking shape"],
  ["review", "Ready to review"], ["ready", "Ready"], ["complete", "Complete"], ["blocked", "Blocked"],
];
const itemKinds = [
  ["", "None"], ["text", "Text"], ["note", "Note"], ["html", "HTML"], ["image", "Image"],
  ["video", "Video"], ["audio", "Audio"], ["pdf", "PDF"], ["markdown", "Markdown"], ["url", "Link"], ["file", "File"],
];
const itemOpeningModes = [
  ["", "Automatic"], ["inline", "Inline"], ["preview", "Preview"], ["standalone", "Standalone"],
  ["external", "External tab"], ["download", "Download"],
];

function itemChoices(name, label, choices, selected) {
  return `<fieldset class="workspace-choice-pills"><legend>${label}</legend>${choices.map(([value, title]) =>
    `<label><input type="radio" name="${name}" value="${value}"${selected === value ? " checked" : ""}><span>${title}</span></label>`).join("")}</fieldset>`;
}

export function itemForm(client, { item, boardId, refresh, opener, snapshot }) {
  const creationSource = structuredClone(snapshot || {revision:client.revision});
  item = item ? structuredClone(Object.fromEntries(['id','title','description','content','preview','revisions','build'].filter(field=>Object.hasOwn(item,field)).map(field=>[field,item[field]]))) : item;
  const c = item?.content || {}, p = item?.preview || {};
  const sectionChoices = [["details", "Details"], ["content", "Content"], ["preview", "Preview"]];
  const sections = `<div class="workspace-item-sections" role="group" aria-label="Item editor sections">${sectionChoices.map(([id, text]) =>
    `<button type="button" data-item-section="${id}" aria-pressed="${id === "details"}">${text}</button>`).join("")}</div>`;
  const dialog = makeDialog(item ? "Edit item" : "Add an idea", `${sections}
    <div data-item-fields="details">
      <label>Title<input name="title" required maxlength="1000" value="${escape(item?.title)}" autofocus></label>
      <label>Description<textarea name="description" rows="2">${escape(item?.description)}</textarea></label>
      ${itemChoices("status", "Status", itemStatuses, item?.build?.state || "ready")}
    </div>
    <div data-item-fields="content" hidden>
      ${itemChoices("kind", "Content type", itemKinds, c.kind || "")}
      <div data-item-source hidden>
        <label>Text or transcript<textarea name="text" rows="2">${escape(c.text)}</textarea></label>
        <label>Web or local app address<input name="url" type="url" value="${escape(c.url)}"></label>
        <div class="workspace-item-resource">
          <label>Resource root<input name="rootId" value="${escape(c.resource?.rootId)}"></label>
          <label>Resource path<input name="path" value="${escape(c.resource?.path)}"></label>
        </div>
        ${itemChoices("openMode", "Open content", itemOpeningModes, c.openMode || "")}
        <label>App start instructions<textarea name="startInstructions" rows="2">${escape(c.startInstructions)}</textarea></label>
      </div>
    </div>
    <div data-item-fields="preview" hidden>
      <label>Preview text<textarea name="previewText" rows="2">${escape(p.text)}</textarea></label>
      <div class="workspace-item-resource">
        <label>Image root<input name="previewRoot" value="${escape(p.resource?.rootId)}"></label>
        <label>Image path<input name="previewPath" value="${escape(p.resource?.path)}"></label>
      </div>
    </div>
    <button type="submit" class="workspace-primary">${item ? "Save item" : "Add idea"}</button>`, async data => {
      const value = key => data.get(key).trim();
      const title = value("title");
      if (!title) throw new Error("Enter a title for this item.");
      const patch = {title, description:data.get("description"), build:{...(item?.build || {message:""}), state:data.get("status")}};
      const kind = value("kind");
      if (kind) {
        const content = {...c, kind};
        for (const key of ["text", "url", "openMode", "startInstructions"]) {
          if (data.get(key) === (c[key] ?? "")) continue;
          if (value(key)) content[key] = key === "text" || key === "startInstructions" ? data.get(key) : value(key);
          else delete content[key];
        }
        if (data.get("rootId") !== (c.resource?.rootId ?? "") || data.get("path") !== (c.resource?.path ?? "")) {
          if (value("rootId") || value("path")) content.resource = {rootId:value("rootId"), path:value("path")};
          else delete content.resource;
        }
        patch.content = content;
      } else if (item?.content) patch.content = null;
      const preview = {...p};
      if (data.get("previewText") !== (p.text ?? "")) {
        if (value("previewText")) preview.text = data.get("previewText");
        else delete preview.text;
      }
      if (data.get("previewRoot") !== (p.resource?.rootId ?? "") || data.get("previewPath") !== (p.resource?.path ?? "")) {
        if (value("previewRoot") || value("previewPath")) preview.resource = {rootId:value("previewRoot"), path:value("previewPath")};
        else delete preview.resource;
      }
      if (Object.keys(preview).length || item?.preview) patch.preview = preview;
      if (item) {
        // Compare the displayed defaults as well as exact canonical fields. An
        // untouched status or absent description must not become a replacement.
        if (title === item.title) delete patch.title;
        if (data.get('description') === (item.description ?? '')) delete patch.description;
        if (data.get('status') === (item.build?.state || 'ready')) delete patch.build;
        if (JSON.stringify(patch.content) === JSON.stringify(item.content) || (!item.content && !patch.content)) delete patch.content;
        if (JSON.stringify(patch.preview) === JSON.stringify(item.preview) || (!item.preview && !Object.keys(patch.preview || {}).length)) delete patch.preview;
        const fields = Object.keys(patch);
        const guardedFields = fields.some(field => ['content','preview','revisions','build'].includes(field))
          ? [...new Set([...fields,'content','preview','revisions','build'])] : fields;
        if (fields.length) await client.guarded('updateItem',{itemId:item.id,patch},guardedFields.map(field => fieldFact('itemField',{itemId:item.id},item,field)));
      } else await client.structural('createItem',{boardId,item:patch},creationSource);
      await refresh();
      toast(item ? "Item updated." : "Idea added.");
    }, {opener, keep:{workspaceId:client.config.workspaceId, id:item ? `edit-item:${item.id}` : `add-item:${boardId}`}});
  const showSection = id => {
    for (const button of dialog.querySelectorAll("[data-item-section]"))
      button.setAttribute("aria-pressed", String(button.dataset.itemSection === id));
    for (const fields of dialog.querySelectorAll("[data-item-fields]")) fields.hidden = fields.dataset.itemFields !== id;
  };
  dialog.querySelector(".workspace-item-sections").addEventListener("click", event => {
    if (event.target.dataset.itemSection) showSection(event.target.dataset.itemSection);
  });
  dialog.addEventListener("invalid", event => {
    const fields = event.target.closest("[data-item-fields]");
    if (fields) showSection(fields.dataset.itemFields);
  }, true);
  const source = dialog.querySelector("[data-item-source]");
  const updateSource = () => {
    source.hidden = dialog.querySelector("[name=kind]:checked").value === "";
    source.querySelector("[name=url]").disabled = source.hidden;
  };
  dialog.addEventListener("change", event => { if (event.target.name === "kind") updateSource(); });
  updateSource();
  return dialog;
}
