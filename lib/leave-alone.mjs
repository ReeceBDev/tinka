// Things this version does not know, saved by a newer Tinka: another kind, shape,
// layout or field. A save that does not touch them goes through and leaves them byte
// for byte as they were; one that would change or replace them is refused.
//
// "Not known" is simply what the checks refuse. So the same checks run on what was saved
// before this write, and what they refuse there must come out of it unchanged, with two
// exceptions, both named in a `may` ({deleted, returned, hidden}, one per board):
// - somebody chose that very thing and deleted it (`deleted`, keys such as "decoration:ID");
// - undo or redo puts exactly the saved bytes back (`returned`, their JSON).
// What is not shown here and would go along (a name on a group, things inside a board)
// needs `hidden`: the request has to say that it means that too. Undo may drop a group it
// had made itself ("own"), once lib/undo-step.mjs has seen that nobody added anything.
import {storeError} from './store.mjs';
import {containerChildKey} from './containers.mjs';

const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
const memberFields = {placementIds:'placement',decorationIds:'decoration'};

// `newer` tells these reasons, written for people, from what the checks say.
export const newerThing = () => Object.assign(storeError(400,'Something here was made by a newer Tinka and this version can’t change it. Update Tinka to edit it. Nothing was changed.'),{newer:true});
export function hiddenThing(what) {
  const error = storeError(409,`This would also delete ${what} from a newer Tinka, which this version doesn’t show. Nothing was deleted.`);
  return Object.assign(error,{code:'NEWER_THINGS_HIDDEN',newer:true});
}

// `check` throws on an entry it does not know. Returns those entries by their exact JSON.
export function unknownIn(entries, check) {
  const unknown = new Map();
  for (const entry of entries) {
    try { check(entry); } catch { unknown.set(JSON.stringify(entry),entry); }
  }
  return unknown;
}

// An unknown container or group without the things in it that were chosen and deleted.
export function withoutDeleted(entry, may) {
  if (!may?.deleted.size) return entry;
  if (Array.isArray(entry.container?.children))
    return {...entry,container:{...entry.container,children:entry.container.children.filter(child => !may.deleted.has(containerChildKey(child)))}};
  const next = {...entry};
  for (const [field,kind] of Object.entries(memberFields))
    if (Array.isArray(entry[field])) next[field] = entry[field].filter(id => !may.deleted.has(`${kind}:${id}`));
  return next;
}

// Whether an unknown `old` entry may have become `now` (undefined: it is gone).
export function allowed(kind, may, now, old) {
  if (!may) return false;
  if (now && may.returned.has(JSON.stringify(now))) return true;
  if (!old) return false;
  const chosen = may.deleted.has(`${kind}:${old.id}`);
  if (kind === 'group') {
    const rest = withoutDeleted(old,may);
    if (now) return same(now,rest);
    const left = Object.keys(memberFields).reduce((sum,field) => sum + (rest[field]?.length || 0),0);
    if (!chosen && (same(rest,old) || left > 1)) return false;
    if (may.hidden !== true && !(may.hidden === 'own' && chosen)) throw hiddenThing('the settings of a group');
    return true;
  }
  if (!now) return chosen;
  if (kind === 'decoration') return !same(now,old) && same(now,withoutDeleted(old,may));
  // Cards and items are only marked as deleted.
  const bare = ({removedAt,removalReason,deletedAt,updatedAt,...rest}) => rest;
  return chosen && same(bare(now),bare(old));
}

// Check every entry as always, except unknown ones that are as they were or may differ.
export function checkEntries(entries, unknown, check, kind, may) {
  const missing = new Map(unknown);
  for (const entry of entries) {
    if (unknown.size) {
      const json = JSON.stringify(entry);
      if (unknown.has(json)) { missing.delete(json); continue; }
      const found = [...missing].find(([,old]) => old?.id === entry?.id);
      if (found) {
        if (!allowed(kind,may,entry,found[1])) throw newerThing();
        missing.delete(found[0]);
        continue;
      }
    }
    try { check(entry); } catch (error) { if (!allowed(kind,may,entry)) throw error; }
  }
  for (const old of missing.values()) if (!allowed(kind,may,undefined,old)) throw newerThing();
}
