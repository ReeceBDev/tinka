import test from 'node:test';
import assert from 'node:assert/strict';
import {readList, openedList, placeName, itemOf, whereYouWere, everythingOpened, openedURL} from '../public/read-places.js';
import {placeKey} from '../public/kept-place.js';

const HOUR = 36e5, now = Date.parse('2026-12-23T12:00:00Z'), W = 'ws';
class Store {
  constructor(entries = {}) { this.map = new Map(Object.entries(entries).map(([key, value]) => [key, typeof value === 'string' ? value : JSON.stringify(value)])); }
  get length() { return this.map.size; }
  key(i) { return [...this.map.keys()][i] ?? null; }
  getItem(key) { return this.map.get(key) ?? null; }
  removeItem(key) { this.map.delete(key); }
}
const note = (hours, more = {}) => ({at:now - hours * HOUR, read:now - hours * HOUR, zoom:1, x:100, y:100, w:1440, h:848, ...more});
const item = (id, title, more = {}) => ({id, title, createdAt:'2026-12-01T00:00:00Z', content:{kind:'text', text:title}, ...more});
const board = (id, items, more = {}) => ({id, title:`Board ${id}`, ownerItemId:`owner-${id}`, decorations:[],
  items:{[`owner-${id}`]:{id:`owner-${id}`, title:id}, ...Object.fromEntries(items.map(entry => [entry.id, entry]))},
  placements:items.map((entry, i) => ({id:`p-${entry.id}`, itemId:entry.id, x:i * 1000, y:0, width:300, height:200})), ...more});
const client = boards => ({get:async url => { const found = boards.find(entry => url === `/api/boards/${entry.id}?changes=0`); if (!found) throw Error('404'); return found; }});
const withStore = async (store, run) => { const before = Object.getOwnPropertyDescriptor(globalThis, 'localStorage'); Object.defineProperty(globalThis, 'localStorage', {value:store, configurable:true}); try { return await run(); } finally { if (before) Object.defineProperty(globalThis, 'localStorage', before); else delete globalThis.localStorage; } };

test('boards you read come newest first; a glance is not reading; a note nobody can read is passed over', () => {
  const store = new Store({[placeKey(W, 'a')]:note(5), [placeKey(W, 'b')]:note(1), [placeKey(W, 'glance')]:{...note(0), read:undefined}, [placeKey(W, 'broken')]:'{"at":', [placeKey('other', 'z')]:note(0),
    [`tinka/${W}/recent-tinkas`]:[{board:'old', key:'items/p-x', at:now - 9 * HOUR}, {board:'b', key:'items/p-y', at:now}, {board:7}, null]});
  assert.deepEqual(readList(W, store).map(entry => [entry.id, !!entry.note]), [['b', true], ['a', true], ['old', false]]);
  assert.deepEqual(openedList(W, store).map(entry => entry.board), ['b', 'old']);
  assert.deepEqual(readList(W, null), []);
});

test('a browser keeps the places of its last two hundred boards', () => {
  const store = new Store(Object.fromEntries(Array.from({length:203}, (_, i) => [placeKey(W, `b${i}`), note(i)])));
  assert.equal(readList(W, store).length, 200);
  assert.equal(store.length, 200);
  assert.equal(store.getItem(placeKey(W, 'b202')), null);
});

test('a place is named after what was open, else the nearest thing with a name; the start has none', () => {
  const at = board('a', [item('one', 'One'), item('two', 'Two')]);
  assert.equal(placeName(at, note(1)), 'One');
  assert.equal(placeName(at, note(1, {open:{key:'items/p-two'}})), 'Two');
  assert.equal(placeName(at, note(1, {rest:true})), '');
  assert.equal(itemOf(at, 'items/p-two').id, 'two');
  assert.equal(itemOf({...at, placements:at.placements.map(p => ({...p, removedAt:'x'}))}, 'items/p-two'), null);
});

test('where you were: three boards, what is new, and nothing about boards that are gone or put away', async () => {
  const fresh = item('new', 'New', {createdAt:'2026-12-23T11:30:00Z'});
  const boards = [board('a', [item('one', 'One'), fresh]), board('b', [item('two', 'Two')]), board('put', [item('x', 'X')]), board('c', [item('three', 'Three')]), board('d', [item('four', 'Four')])];
  boards[2].items['owner-put'].archivedAt = '2026-12-22T00:00:00Z';
  const store = new Store({...Object.fromEntries(['a', 'gone', 'put', 'b', 'c', 'd'].map((id, i) => [placeKey(W, id), note(i + 1)])), [`tinka/${W}/recent-tinkas`]:[{board:'a', key:'items/p-one', at:now}, {board:'a', key:'items/p-lost', at:now}, {board:'gone', key:'items/p-1', at:now}]});
  await withStore(store, async () => {
    const found = await whereYouWere(client(boards), W);
    assert.deepEqual(found.map(place => [place.id, place.place, place.fresh.length]), [['a', 'One', 1], ['b', 'Two', 0], ['c', 'Three', 0]]);
    assert.deepEqual(found[0].opened.map(thing => thing.item.title), ['One']);
    assert.deepEqual((await whereYouWere(client(boards), W, {skip:'a'})).map(place => place.id), ['b', 'c', 'd']);
    const all = await everythingOpened(client(boards), W);
    assert.deepEqual(all.map(openedURL), ['/boards/a/#items/p-one']);
  });
  // Looked in a minute ago without reading: still what is new since you read.
  await withStore(new Store({[placeKey(W, 'a')]:note(3, {at:now - 6e4})}), async () => assert.deepEqual((await whereYouWere(client(boards), W)).map(place => [place.at, place.place, place.fresh.length]), [[now - 3 * HOUR, '', 1]]));
  await withStore(new Store(), async () => assert.deepEqual(await whereYouWere(client(boards), W), []));
});
