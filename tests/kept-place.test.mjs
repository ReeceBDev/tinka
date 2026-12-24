import test from 'node:test';
import assert from 'node:assert/strict';
import {newSince, nearest, parsePlace, placeOf, readPlace, Reading, viewOf, worthSaying, writePlace} from '../public/kept-place.js';

const size = {width: 1440, height: 848}, origin = {x: 70, y: 70};
const box = (id, x, y, width = 300, height = 200, more = {}) => ({id, x, y, width, height, ...more});
const things = [box('a', 0, 0), box('b', 2000, 3000), box('area', 1500, 2500, 4000, 4000, {drawn: true})];
const viewAt = (x, y, zoom = .8, o = origin) => ({zoom, x: size.width / 2 - (x + o.x) * zoom, y: size.height / 2 - (y + o.y) * zoom});
const middle = (view, o = origin, s = size) => [(s.width / 2 - view.x) / view.zoom - o.x, (s.height / 2 - view.y) / view.zoom - o.y].map(Math.round);
const kept = (x, y, more = {}) => ({at: 1, ...placeOf({view: viewAt(x, y), origin, size, things, ...more})});

test('a place comes back to the same spot at the same size', () => {
  const note = parsePlace(JSON.stringify(kept(2100, 3100)));
  assert.equal(note.near.id, 'b');
  assert.deepEqual([note.near.dx, note.near.dy, note.zoom], [100, 100, .8]);
  assert.deepEqual(middle(viewOf(note, {origin, size, things})), [2100, 3100]);
});

test('another window size keeps the same thing in the middle', () => {
  const small = {width: 1000, height: 600}, view = viewOf(kept(2100, 3100), {origin, size: small, things});
  assert.deepEqual([...middle(view, origin, small), view.zoom], [2100, 3100, .8]);
});

test('a board that grew to the left and up does not move the place', () => {
  const grown = {x: 970, y: 570}, more = [...things, box('new', -900, -500)];
  assert.deepEqual(middle(viewOf(kept(2100, 3100), {origin: grown, size, things: more}), grown), [2100, 3100]);
});

test('you go with a thing that moved; without it, the same spot, else the start', () => {
  const note = kept(2100, 3100), at = list => { const view = viewOf(note, {origin, size, things: list}); return view && middle(view); };
  assert.deepEqual(at([things[0], box('b', 5000, 100)]), [5100, 200]);
  assert.deepEqual(at([things[0], box('c', 2200, 3200)]), [2100, 3100]);
  assert.equal(at([things[0]]), null);
});

test('a large area counts only when nothing else is near', () => {
  const window = {width: 1800, height: 1060};
  assert.equal(nearest(things, 2350, 3050, window).id, 'b');
  assert.equal(nearest([things[2]], 2350, 3050, window).id, 'area');
  assert.equal(nearest([], 0, 0, window), null);
});

test('the start stays the start when the window has another size', () => {
  const note = kept(200, 200, {rest: true});
  assert.ok(viewOf(note, {origin, size, things}));
  assert.equal(viewOf(note, {origin, size: {width: 1000, height: 600}, things}), null);
});

test('a note that cannot be read is no note, and a damaged part is left out', () => {
  for (const text of [null, '', '{', '[]', '7', '"x"', '{"at":"soon"}', '{}']) assert.equal(parsePlace(text), null, String(text));
  assert.deepEqual(parsePlace('{"at":5,"zoom":0,"x":1,"y":2,"near":{"id":4},"grid":[],"open":{"key":""}}'), {at: 5});
  assert.deepEqual(parsePlace('{"at":5,"zoom":1,"x":1,"y":2,"near":{"id":"a"}}'), {at: 5, zoom: 1, x: 1, y: 2});
  const broken = {getItem() { throw Error('denied'); }, setItem() { throw Error('full'); }};
  assert.equal(readPlace(broken, 'k'), null); assert.equal(readPlace(null, 'k'), null);
  writePlace(broken, 'k', {at: 1}); writePlace(null, 'k', {at: 1});
});

test('new since: added Tinkas and boards, once each, newest first; never changed or put away ones', () => {
  const at = Date.parse('2026-12-23T10:00:00Z'), item = (id, hour, more = {}) => [id, {id, createdAt: `2026-12-23T${hour}:00:00Z`, ...more}];
  const place = (id, itemId, more = {}) => ({id, itemId, ...more});
  const board = {ownerItemId: 'self', items: Object.fromEntries([item('old', '08', {changed: {at: '2026-12-23T12:00:00Z'}}), item('one', '11'), item('two', '12'), item('gone', '12'), item('kept', '12', {archivedAt: 'x'}), item('self', '12')]),
    placements: [place('p0', 'old'), place('p1', 'one'), place('p1b', 'one'), place('p2', 'two'), place('p3', 'gone', {removedAt: 'x'}), place('p4', 'kept'), place('p5', 'self'), place('p6', 'missing')]};
  assert.deepEqual(newSince(board, at), ['p2', 'p1']);
  assert.deepEqual(newSince(board, Date.parse('2026-12-23T13:00:00Z')), []);
  assert.deepEqual(newSince(board, undefined), []); assert.deepEqual(newSince(null, at), []);
});

test('the line comes for something new or after more than a day', () => {
  const hour = 3600e3;
  assert.equal(worthSaying({at: 0}, 0, 2 * hour), false);
  assert.equal(worthSaying({at: 0}, 1, 2 * hour), true);
  assert.equal(worthSaying({at: 0}, 0, 25 * hour), true);
});

test('reading is ten seconds of moving about, or doing something', () => {
  const glance = new Reading(); for (let t = 0; t <= 9000; t += 500) glance.used(t); assert.equal(glance.real, false);
  glance.used(10000); assert.equal(glance.real, true);
  const away = new Reading(); away.used(0); away.used(3600e3); assert.equal(away.real, false, 'a page left open is not read');
  const wrote = new Reading(); wrote.did(); assert.equal(wrote.real, true);
});
