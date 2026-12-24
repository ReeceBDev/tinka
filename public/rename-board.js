// Renaming a board where its name stands: press it, type, Enter. Escape keeps the old name.
// Enter and a press elsewhere in Tinka save. Another app, another tab or closing this one never
// does: a name half typed is kept like all typed words (typed-words.js), for the next time.
import {fieldFact, toast, showFailure} from './workspace.js';
import {TypedWords, whileTyping} from './typed-words.js';

/** Put a field in the place of a name. save(title) runs only for a new name and says whether it was
 *  saved; when it was not, the field stays with what was typed. done() follows once the field is gone.
 *  words: {get, put, drop} keep what is typed until then. shown: a newer name than the page has. */
export function renameField(heading, title, {save, words, shown = title, done = () => {}}) {
  title = shown;
  if (heading.querySelector('input')) return;
  const input = document.createElement('input'), kept = [...heading.childNodes], begun = words.get();
  Object.assign(input, {className:'rename-field', value:begun || title, maxLength:1000, autocomplete:'off', spellcheck:true});
  input.setAttribute('aria-label', 'Name of this board');
  heading.replaceChildren(input); input.focus({preventScroll:true}); input.select();
  if (begun && begun !== title) toast('You had begun this name. Escape keeps the old one.');
  const keeping = whileTyping(() => { if (!over || again) input.value.trim() && input.value !== (over ? going : title) ? words.put(input.value) : words.drop(); }), closing = () => keeping.now();
  // again: pressed once more while the name was being saved; then the field stays for the next one.
  let over = false, refused = false, ending = null, again = false, then = null, going = '';
  const end = keep => ending = finish(keep);
  const finish = async keep => {
    if (over) { if (again) then = {keep}; return ending; }
    over = true;
    const next = input.value.trim();
    if (keep && next && (refused || next !== title)) {
      going = next; input.blur(); input.setAttribute('aria-busy', 'true');
      const saved = await save(next), after = then;
      input.removeAttribute('aria-busy'); then = null;
      if (!saved) { again = over = false; refused = true; input.focus({preventScroll:true}); return false; }
      kept[0].textContent = title = next;
      if (again && heading.contains(input)) {
        again = over = refused = false;
        if (after) return finish(after.keep);
        keeping.soon();
        return true;
      }
    }
    keeping.stop(); words.drop();
    removeEventListener('pagehide', closing); removeEventListener('pointerdown', elsewhere, true);
    // Drawing the page again may already have put the new name here.
    if (heading.contains(input)) heading.replaceChildren(...kept);
    done();
    return true;
  };
  // Going on to something else in Tinka saves the new name; after a refusal only Enter does. A press
  // on a link waits for the save: a refused name keeps you here with the words you typed.
  const blurred = () => {
    if ((over ? !again : refused) || !document.hasFocus()) return; // Another app or tab: the field stays as it is.
    void end(true);
    const pressed = new AbortController(), {signal} = pressed;
    addEventListener('click', async event => {
      pressed.abort();
      const link = event.target.closest?.('a[href]');
      if (!link || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault(); event.stopImmediatePropagation();
      if (await ending) link.click();
    }, {capture:true, signal});
    for (const type of ['pointerdown', 'keydown']) addEventListener(type, () => pressed.abort(), {capture:true, signal});
  };
  input.addEventListener('keydown', event => {
    event.stopPropagation();
    if (event.isComposing) return;
    if (event.key === 'Enter' || event.key === 'Escape') { event.preventDefault(); void end(event.key === 'Enter'); }
  });
  for (const type of ['pointerdown', 'dblclick']) input.addEventListener(type, event => event.stopPropagation());
  input.addEventListener('click', event => { event.stopPropagation(); event.preventDefault(); }); // The name may stand inside a link.
  input.addEventListener('input', () => keeping.soon());
  input.addEventListener('blur', blurred);
  input.addEventListener('focus', () => { if (over && !again) { again = true; input.addEventListener('click', () => input.select(), {once:true}); input.select(); } });
  // The canvas keeps the focus where it is when pressed, so the field is told.
  const elsewhere = event => { if (event.target !== input) input.blur(); };
  addEventListener('pointerdown', elsewhere, true);
  addEventListener('pagehide', closing);
}

// A new name is two saves, the board's and its card's. Going to another page cuts off a save that has
// begun, so the page hands both to the browser as it goes. Each keeps its operation ID, so one
// that had arrived already is not done twice.
const waiting = new Set();
const handOver = ({client, body}) => void fetch('/api/operations', {method:'POST', keepalive:true, headers:{'Content-Type':'application/json', 'x-tinka-workspace':client.config.workspaceId}, body:JSON.stringify(body)}).catch(() => {});
addEventListener('pagehide', () => waiting.forEach(handOver));
const prepare = (client, type, data, facts) => {
  const operationId = crypto.randomUUID(), write = {client, body:{type:'guarded', operation:{type, ...data}, baseline:{version:1, facts}, operationId}};
  waiting.add(write);
  return {drop:() => waiting.delete(write), run:() => client.guarded(type, data, facts, {operationId}).finally(() => waiting.delete(write))};
};
// Board ID -> {title, was, at}: the name just given here to a board and its card, and those both had before.
// The page reads them again a moment later; until then a second rename starts from here.
const given = new Map(), SOON = 30000;
/** {save, words} for renameField. save(title): the board's new name, and its card's when both read the same. Each save
 *  checks the name that was on screen, so a name someone else gave meanwhile is never replaced unseen. */
export function boardRenamer(client, {board, owner, refresh}) {
  let now = {title:board.title, card:owner?.title};
  // The page still shows the state before the last rename, or the one between its two saves.
  const last = given.get(board.id);
  if (last && Date.now() - last.at < SOON && last.was.has(now.card) && (now.title === last.title || last.was.has(now.title))) now = {title:last.title, card:last.title};
  else given.delete(board.id);
  const shown = now.title;
  const save = async (title, undoing = false) => {
    const before = now.title, both = owner && now.card === before;
    const name = prepare(client, 'updateBoard', {boardId:board.id, patch:{title}}, [fieldFact('boardField', {boardId:board.id}, {title:before}, 'title')]);
    const label = both && prepare(client, 'updateItem', {itemId:owner.id, patch:{title}}, [fieldFact('itemField', {itemId:owner.id}, {title:before}, 'title')]);
    const was = new Set(given.get(board.id)?.was).add(before);
    try { await name.run(); }
    catch (error) {
      given.delete(board.id);
      if (label) label.drop();
      const latest = error.conflict && await client.get(`/api/boards/${encodeURIComponent(board.id)}?changes=0`).catch(() => null);
      if (!latest) showFailure(error);
      else {
        now = {title:latest.title, card:latest.items?.[latest.ownerItemId]?.title};
        toast(undoing ? `Somebody has called it “${now.title}” since, so that name stays.` : `Somebody just called it “${now.title}”. Press Enter to use your name instead.`, {seconds:12});
      }
      return false;
    }
    let card = true, says = before;
    if (label) try { await label.run(); } catch {
      card = false;
      says = await client.get(`/api/boards/${encodeURIComponent(board.id)}?changes=0`).then(latest => latest.items[latest.ownerItemId].title).catch(() => before);
    }
    now = {title, card:label && card ? title : now.card};
    if (label && card) given.set(board.id, {title, was, at:Date.now()}); else given.delete(board.id);
    toast(!card ? `Renamed. Its card still says “${says}”.` : undoing ? 'The old name is back.' : 'Renamed.', undoing ? {} : {action:'Undo', run:() => save(before, true)});
    void refresh().catch(() => {});
    return true;
  };
  const kept = new TypedWords(client.config.workspaceId, 'names');
  const words = {
    get() { kept.claimLeft(id => id === board.id); return kept.get(board.id)?.title || ''; },
    put(title) { kept.put(board.id, {title}); }, drop() { kept.drop(board.id); },
  };
  return {save:title => save(title), words, shown};
}
