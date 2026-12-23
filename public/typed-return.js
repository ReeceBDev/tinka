// What a board does with words that were typed on it and never saved (typed-words.js): board text
// and documents save themselves again with an Undo, Quick jot opens again with its words, dialogs
// offer to open, and comment drafts go back to where the comment card looks for them.
import {TypedWords} from "./typed-words.js";
import {dialogTypedWords, itemForm, makeDialog, newBoardDialog, escape, resourceURL, toast} from "./workspace.js";
import {readSource} from "./document-editor.js";
import {swapFetch} from "./update-hold.js";

// Once, when the page loads. A page somebody already works in is left alone: what waits then comes
// with the next load, or when its box is opened. Nothing here takes the keyboard.
export function installTypedReturn(board) {
  let touched = false;
  const touch = event => { if (event.isTrusted) touched = true; };
  for (const type of ["pointerdown", "keydown"]) window.addEventListener(type, touch, true);
  const quiet = () => !touched && !board.commandBusy() && !board.whiteboard?.editing && !board.documentEditing &&
    !document.querySelector(".ct-card,.quick-jot") && !document.activeElement?.closest("input,textarea,select,iframe,[contenteditable]");
  const look = async () => {
    if (!quiet()) return;
    try { await returnTypedWords(board, quiet); } catch (error) { console.warn("Typed words not checked:", error.message); }
  };
  const start = async () => {
    await look();
    // The page before this one can still be closing.
    setTimeout(async () => { await look(); for (const type of ["pointerdown", "keydown"]) window.removeEventListener(type, touch, true); }, 1500);
  };
  if (!document.hidden) start();
  else document.addEventListener("visibilitychange", start, {once:true});
}

export async function returnTypedWords(board, quiet = () => true) {
  for (const step of [returnCommentDrafts, () => board.whiteboard?.restoreDrafts(), returnDocuments, returnQuickJot, offerDialogs])
    if (quiet()) await step(board);
}

// ---------- comments ----------
// The comment card and the conversation panel keep their drafts in this tab's sessionStorage. A copy
// here outlives the tab.
async function returnCommentDrafts(board) {
  const {readDrafts, adoptDraft} = await import("./comment-thread.js");
  await board.typed.claim((id, {at, ...value}) => {
    if (document.querySelector(".ct-card")) return false;
    if (id.startsWith("comment:")) {
      const key = id.slice(8), mine = readDrafts(board)[key];
      if (mine && mine.text !== value.text) return false;
      if (!mine) adoptDraft(board, key, value);
      return true;
    }
    return id.startsWith("talk:") && !!board.feedback?.adoptDraft(value.draft);
  });
}

// ---------- Quick jot ----------
async function returnQuickJot(board) {
  let found = null;
  await board.typed.claim((id, value) => id === "jot" && !document.querySelector(".quick-jot") && (found = value, true));
  if (found && (found.open || found.waiting?.length)) await board.quickJot({focus:false});
}

// ---------- dialogs ----------
async function offerDialogs(board) {
  const typed = dialogTypedWords(board.config.workspaceId), id = board.snapshot.id;
  const items = board.snapshot.items || {};
  const opens = key => key === `add-item:${id}` || key === `new-board:${id}` || (key.startsWith("edit-item:") && !!items[key.slice(10)]);
  const found = [];
  await typed.claim((key, value) => {
    if (value.closed || value.offered || !opens(key)) return false;
    found.push([key, value]); return true;
  });
  if (!found.length) return;
  const [key, value] = found[0];
  for (const [other, entry] of found) typed.put(other, {...entry, offered:true});
  const refresh = () => board.refresh();
  toast(`What you typed in “${value.name}” is kept.`, {action:"Open", run:() => {
    if (key.startsWith("new-board:")) board.newBoard();
    else itemForm(board.client, key.startsWith("edit-item:") ? {item:board.snapshot.items[key.slice(10)], refresh}
      : {snapshot:board.structuralSource(), boardId:id, refresh});
  }});
}

// ---------- documents ----------
async function save(board, itemId, text, baseRevision) {
  const response = await swapFetch(`/api/documents/${encodeURIComponent(itemId)}`, {method:"PUT",
    headers:{"Content-Type":"application/json", "x-tinka-workspace":board.config.workspaceId}, body:JSON.stringify({text, baseRevision})}, {workspaceId:board.config.workspaceId});
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Save failed (${response.status}).`);
  return data;
}
/** Documents whose text never reached the file. `ended`: the document whose editor just closed unsaved. */
export async function returnDocuments(board, ended) {
  const typed = board.documentWords ||= new TypedWords(board.config.workspaceId, "documents");
  const items = board.snapshot.items || {}, later = board.documentsLater ||= new Set(), found = [];
  if (ended) later.delete(ended);
  const take = (id, value) => {
    const item = items[id];
    if (!board.editableDocument(item) || board.documentEditing?.itemId === id || typeof value.text !== "string") return false;
    return true;
  };
  await typed.claim(take);
  if (ended) await typed.claim((id, value) => id === ended && take(id, value), {alive:true});
  for (const id of typed.mine()) if (!later.has(id) && items[id]) found.push({id, item:items[id], ...typed.get(id)});
  for (const {id, item, text, revision} of found) {
    let now;
    try { now = await readSource(resourceURL(item.content.resource)); } catch { continue; } // Kept; the next visit tries again.
    if (now.text === text) { typed.drop(id); continue; }
    if (now.revision === revision) {
      try {
        const saved = await save(board, id, text, revision); typed.drop(id);
        toast(`The words you were typing in “${item.title}” are back.`, {action:"Undo", run:async () => {
          try { await save(board, id, now.text, saved.revision || (await readSource(resourceURL(item.content.resource))).revision); }
          catch (error) { toast(`Not undone. ${error.message}`); }
        }});
        continue;
      } catch {}
      try { now = await readSource(resourceURL(item.content.resource)); } catch { continue; }
    }
    later.add(id);
    const current = now;
    toast(`“${item.title}” changed elsewhere while you were writing in it. Your words are kept.`, {action:"See both", seconds:30,
      run:() => reviewDocument(board, typed, {id, item, text, now:current})});
    return; // One question at a time; the next page load brings the others.
  }
}
function reviewDocument(board, typed, {id, item, text, now}) {
  const dialog = makeDialog("Two versions of a document",
    `<p>“${escape(item.title)}” changed elsewhere while you were writing in it. Nothing was overwritten. Close this to decide after the next reload.</p>
    <label>Saved now<textarea readonly rows="8">${escape(now.text)}</textarea></label><label>Yours<textarea name="text" rows="8">${escape(text)}</textarea></label>
    <button type="button" data-keep-saved>Keep the saved one</button><button type="submit" class="workspace-primary">Save yours</button>`,
    async values => { await save(board, id, String(values.get("text") ?? "").replace(/\r\n/g, "\n"), now.revision); typed.drop(id); });
  dialog.querySelector("[data-keep-saved]").onclick = () => { typed.drop(id); dialog.querySelector(".workspace-close").click(); };
}
