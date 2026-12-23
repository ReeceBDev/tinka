import test from 'node:test';
import assert from 'node:assert/strict';
import {orderIsSet, readingOrder, stepSequence} from '../public/reading-order.js';

const tile = (id, x, y, width = 300, height = 200, extra = {}) => ({id, x, y, width, height, ...extra});
const region = (id, x, y, width, height) => ({id, type: 'region', x, y, width, height});
const board = (placements, more = {}) => ({placements, reviewOrder: placements.map(p => p.id), decorations: [], ...more});
const read = (...args) => readingOrder(board(...args)).join(' ');

test('Next goes row by row, whatever the order of adding', () => {
  assert.equal(read([tile('f', 700, 300), tile('b', 350, 0), tile('d', 0, 300), tile('c', 700, 0), tile('a', 0, 0), tile('e', 350, 300)]), 'a b c d e f');
});

test('small differences in height do not break a row', () => {
  assert.equal(read([tile('c', 700, -30), tile('b', 350, 45), tile('a', 0, 10), tile('f', 700, 230), tile('d', 0, 260), tile('e', 350, 285)]), 'a b c d e f');
  assert.equal(read([tile('b', 400, 0, 500, 900), tile('a', 0, 350), tile('c', 1000, 400, 100, 100)]), 'a b c', 'things centered on a tall one');
});

test('a tall Tinka beside rows does not mix them', () => {
  const small = [tile('a', 0, 0), tile('b', 350, 0), tile('c', 0, 300), tile('d', 350, 300)];
  assert.equal(read([tile('tall', 700, 0, 300, 520), ...small]), 'a b c d tall');
  assert.equal(read([...small, tile('tall', -400, 0, 300, 520)]), 'tall a b c d');
});

test('areas are finished one at a time, top to bottom and then left to right', () => {
  const tiles = [tile('r1', 1100, 50), tile('l3', 50, 350), tile('l1', 50, 50), tile('l2', 400, 50), tile('r2', 1100, 350), tile('head', 0, -300), tile('foot', 0, 900)];
  assert.equal(read(tiles, {decorations: [region('right', 1050, 0, 400, 600), region('left', 0, 20, 800, 600)]}), 'head l1 l2 l3 r1 r2 foot', 'regions');
  assert.equal(read(tiles, {groups: [{id: 'g', placementIds: ['l1', 'l2', 'l3'], decorationIds: []}, {id: 'h', placementIds: ['r1', 'r2'], decorationIds: []}]}), 'head l1 l2 l3 r1 r2 foot', 'groups');
  const container = (id, x, ids) => ({...region(id, x, 0, 420, 600), shape: 'rounded', container: {layout: 'vertical', children: ids.map(placementId => ({placementId}))}});
  assert.equal(read([tile('b1', 510, 20), tile('a1', 10, 20), tile('b2', 510, 300), tile('a2', 10, 300)], {decorations: [container('B', 500, ['b1', 'b2']), container('A', 0, ['a1', 'a2'])]}), 'a1 a2 b1 b2', 'containers');
});

test('four uneven areas go top to bottom, then left to right', () => {
  const at = [['A', 0, 0, 900], ['B', 1000, 40, 600], ['D', 1000, 700, 800], ['C', 0, 1000, 500]];
  assert.equal(read(at.map(([id, x, y]) => tile(id, x + 20, y + 20)), {decorations: at.map(([id, x, y, h]) => region(id, x, y, 800, h))}), 'A B C D');
});

test('an area in an area is read where it stands; a small sticky is no area', () => {
  const tiles = [tile('z', 50, 700), tile('in2', 450, 320), tile('in1', 450, 60), tile('a', 50, 60), tile('b', 50, 320)];
  assert.equal(read(tiles, {decorations: [region('outer', 0, 0, 900, 1000), region('inner', 420, 20, 400, 560), region('sticky', 150, 100, 120, 120)]}), 'a b in1 in2 z');
  assert.equal(read([tile('b', 400, 20), tile('a', 20, 20)], {decorations: [region('r', 0, 0, 800, 300)], groups: [{id: 'g', placementIds: ['a', 'b'], decorationIds: ['r']}]}), 'a b', 'a group around its own region');
});

test('an order set on purpose stays; one that only grew by adding does not count', () => {
  const placements = [tile('c', 700, 0), tile('a', 0, 0), tile('b', 350, 0)];
  assert.equal(orderIsSet(board(placements)), false);
  assert.deepEqual(stepSequence(board(placements)), ['a', 'b', 'c']);
  const set = board(placements, {reviewOrder: ['b', 'c', 'a']});
  assert.equal(orderIsSet(set), true);
  assert.deepEqual(stepSequence(set), ['b', 'c', 'a']);
  // Added later: at the end, wherever it stands.
  assert.deepEqual(stepSequence({...set, placements: [...placements, tile('new', -400, 0)], reviewOrder: ['b', 'c', 'a', 'new']}), ['b', 'c', 'a', 'new']);
  // A shorter list was chosen; the rest follows as seen.
  assert.deepEqual(stepSequence(board(placements, {reviewOrder: ['c']})), ['c', 'a', 'b']);
  assert.equal(orderIsSet(board(placements, {reviewOrder: []})), false);
  // Removing one leaves the order of adding.
  assert.equal(orderIsSet({placements: [placements[0], {...placements[1], removedAt: 'x'}, placements[2]], reviewOrder: ['c', 'b']}), false);
  assert.deepEqual(stepSequence(board(placements), new Set(['a', 'c'])), ['a', 'c'], 'hidden ones are left out');
});

test('every Tinka appears once, and 300 are ordered at once', () => {
  const many = Array.from({length: 300}, (_, i) => tile(`p${i}`, (i * 7919 % 20) * 340 + i % 13, (i * 104729 % 15) * 240 + i % 37, 300, 150 + i % 90));
  const busy = board(many, {decorations: Array.from({length: 60}, (_, i) => region(`r${i}`, (i % 10) * 680, Math.floor(i / 10) * 600, 660, 580))});
  const start = performance.now(), order = readingOrder(busy);
  assert.ok(performance.now() - start < 100, 'fast enough to run on every change');
  assert.deepEqual([...order].sort(), many.map(p => p.id).sort());
});
