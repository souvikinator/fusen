import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanPicture, rememberPage, takeChanges } from '../web/overlay/changes.js';
import {
  cleanAnchor,
  cleanBubble,
  cleanChanges,
  cleanIds,
  cleanMarks,
  cleanPhoto,
  cleanSeen,
  cleanPlaces,
  cleanPoints,
  cleanRemembered,
  distance,
} from '../web/overlay/clean.js';
import { newPositions } from '../web/overlay/diff.js';
import limits from '../web/overlay/limits.js';

test('an anchor keeps only the fields fusen uses, at the sizes it allows', () => {
  const anchor = cleanAnchor({ quote: 'q'.repeat(3000), selector: 'p', x: 4, y: -1, text: 7, onclick: 'evil()' });
  assert.deepEqual(new Set(Object.keys(anchor)), new Set(['quote', 'selector', 'x', 'y']));
  assert.equal(anchor.quote.length, 2000);
  assert.deepEqual([anchor.x, anchor.y], [1, 0], 'positions are fractions of the element');
  for (const notAnAnchor of [null, undefined, 'p', 7]) {
    assert.equal(cleanAnchor(notAnAnchor), null);
  }
});

test('an anchor keeps the kind of its element and the piece its spot is beside', () => {
  const near = {
    piece: { quote: 'seven', selector: 'main > p', near: { piece: { quote: 'q' } }, onclick: 'evil()' },
    across: { of: 'piece', at: 1.4, by: 12.5, unit: 'em' },
    down: { of: 'box', at: 0, by: -8 },
  };
  const anchor = cleanAnchor({ selector: 'main', tag: 'main', near });
  assert.deepEqual(anchor, {
    selector: 'main',
    tag: 'main',
    near: {
      piece: { quote: 'seven', selector: 'main > p' },
      across: { of: 'piece', at: 1, by: 12.5 },
      down: { of: 'box', at: 0, by: -8 },
    },
  });
  const broken = [
    { ...near, piece: {} },
    { ...near, piece: 'seven' },
    { ...near, across: { of: 'page', at: 0, by: 0 } },
    { ...near, down: { of: 'box', at: '0', by: 0 } },
    { ...near, down: { of: 'box', at: 0, by: Infinity } },
    { piece: near.piece, across: near.across },
    'seven',
    null,
  ];
  for (const notNear of broken) {
    assert.deepEqual(cleanAnchor({ selector: 'main', near: notNear }), { selector: 'main' });
  }
});

test('points are kept only with an id and two real numbers', () => {
  const points = cleanPoints([
    { id: 'c_1', x: 10, y: 20, extra: true },
    { id: 'c_2', x: NaN, y: 1 },
    { id: 3, x: 1, y: 1 },
    { x: 1, y: 1 },
    null,
  ]);
  assert.deepEqual({ ...points }, { c_1: { x: 10, y: 20 } });
  assert.deepEqual(Object.keys(cleanPoints('nope')), []);
});

test('a thread the page looked for and could not place is null, unless it also has a point', () => {
  const points = cleanPoints([{ id: 'c_1', x: 1, y: 2 }], ['c_1', 'c_2', 7, null]);
  assert.deepEqual({ ...points }, { c_1: { x: 1, y: 2 }, c_2: null });
  assert.deepEqual({ ...cleanPoints([], 'nope') }, {});
  assert.deepEqual(cleanIds(['c_1', 7, null]), new Set(['c_1']));
  assert.deepEqual(cleanIds('nope'), new Set());
});

test('a distance is a real number, never negative', () => {
  assert.equal(distance(1200.5), 1200.5);
  for (const notADistance of [-40, NaN, Infinity, '9', undefined]) {
    assert.equal(distance(notADistance), 0);
  }
});

test('a selection bubble needs a place, a pin and an anchor', () => {
  const bubble = { x: 1, y: 2, pin: { x: 3, y: 4 }, anchor: { quote: 'text' } };
  assert.deepEqual(cleanBubble(bubble), { x: 1, y: 2, pin: { x: 3, y: 4 }, anchor: { quote: 'text' } });
  assert.equal(cleanBubble({ ...bubble, pin: null }), null);
  assert.equal(cleanBubble({ ...bubble, anchor: 'text' }), null);
  assert.equal(cleanBubble(null), null);
});

const NONE = { count: 0, position: -1, isUpdate: false, unpublished: null };

test('change counts are whole numbers, never negative', () => {
  assert.deepEqual(cleanChanges({ count: 2.7, position: 1 }), { ...NONE, count: 2, position: 1 });
  assert.deepEqual(cleanChanges({ count: -3, position: 'first' }), NONE);
  assert.deepEqual(cleanChanges({}), NONE);
  assert.deepEqual(cleanChanges({ unpublished: 3.9, isUpdate: true }), { ...NONE, unpublished: 3, isUpdate: true });
  assert.equal(cleanChanges({ unpublished: 'many', isUpdate: 'yes' }).unpublished, null);
  assert.equal(cleanChanges({ isUpdate: 'yes' }).isUpdate, false, 'only a real true counts as an update');
});

test('a picture from the page holds short strings, and never too many', () => {
  const picture = cleanPicture({
    keys: ['abc', 7, 'x'.repeat(40)],
    fileKeys: ['f1'],
    moving: [{}, 'a1'],
    more: 'nope',
  });
  assert.deepEqual(picture, { keys: ['abc', '', 'x'.repeat(16)], fileKeys: ['f1'], moving: ['a1'] });
  assert.equal(cleanPicture({ keys: Array.from({ length: 60_000 }, () => 'k') }).keys.length, 50_000);
  assert.deepEqual(cleanPicture('nope'), { keys: [], fileKeys: [], moving: [] });
  assert.deepEqual(cleanPicture(null), { keys: [], fileKeys: [], moving: [] });
});

test("fusen's own picture of a page is compared whole, however big the page is", () => {
  const keys = Array.from({ length: 60_000 }, (_, part) => `k${part % 7}`);
  const saved = new Map();
  const storage = {
    getItem: (key) => saved.get(key) ?? null,
    setItem: (key, value) => saved.set(key, value),
    removeItem: (key) => saved.delete(key),
  };
  rememberPage('p_1', storage, { keys, fileKeys: [], moving: [] });

  const before = takeChanges('p_1', storage);

  assert.deepEqual(newPositions(before.keys, keys.with(59_999, 'new')), [59_999]);
  assert.equal(
    newPositions(
      before.keys,
      keys.map((key) => `${key}!`),
    ).length,
    60_000,
  );
});

test('a pin for a thread called __proto__ is an ordinary pin', () => {
  const points = cleanPoints([{ id: '__proto__', x: 1, y: 2 }]);
  assert.deepEqual(Object.entries(points), [['__proto__', { x: 1, y: 2 }]]);
  assert.equal(Object.getPrototypeOf(points), null);
});

test('only the marks a pin can have are taken from the page', () => {
  const marks = cleanMarks({ c_1: 'removed', c_2: 'changed', c_3: 'unsure', c_4: 'open flash', c_5: 7, c_6: '' });
  assert.deepEqual(
    [...marks],
    [
      ['c_1', 'removed'],
      ['c_2', 'changed'],
      ['c_3', 'unsure'],
    ],
  );
  for (const nothing of [undefined, null, 'removed', 7]) {
    assert.equal(cleanMarks(nothing).size, 0);
  }
});

const PLACE = { source: 'abc', memory: { from: 0 } };
const READING = [['Total', false, true]];

test('a place from the page is kept only whole and with its reading', () => {
  const sent = { place: { ...PLACE, reading: 'mine', onclick: 'evil()' }, reading: READING };
  assert.deepEqual(cleanRemembered(sent), { place: PLACE, reading: READING });
  const broken = [
    { place: PLACE },
    { reading: READING },
    { place: { ...PLACE, source: '' }, reading: READING },
    { place: { ...PLACE, source: 7 }, reading: READING },
    { place: { ...PLACE, memory: [] }, reading: READING },
    { place: { ...PLACE, memory: 'there' }, reading: READING },
    { place: PLACE, reading: 'Total' },
    { place: 'here', reading: READING },
    {},
    null,
  ];
  for (const message of broken) {
    assert.deepEqual(cleanRemembered(message), {}, JSON.stringify(message));
  }
  const bubble = { x: 1, y: 2, pin: { x: 3, y: 4 }, anchor: { quote: 'text' } };
  assert.deepEqual(cleanBubble({ ...bubble, place: PLACE, reading: READING }), {
    ...bubble,
    place: PLACE,
    reading: READING,
  });
  assert.deepEqual(cleanBubble({ ...bubble, place: PLACE }), bubble);
});

test('places taken again are kept with a source, a reading and memories that are objects', () => {
  const sent = { source: 'abc', reading: READING, memories: { c_1: { from: 0 }, c_2: 'there', c_3: [] }, extra: 1 };
  const kept = { source: 'abc', reading: READING, memories: { c_1: { from: 0 } }, isStood: false };
  assert.deepEqual(cleanPlaces(sent), kept);
  assert.deepEqual(cleanPlaces({ ...sent, isStood: true }), { ...kept, isStood: true });
  assert.deepEqual(cleanPlaces({ ...sent, isStood: 'yes' }), kept);
  for (const message of [
    { ...sent, source: '' },
    { ...sent, reading: {} },
    { ...sent, memories: { c_2: 'there' } },
    { ...sent, memories: null },
    {},
  ]) {
    assert.equal(cleanPlaces(message), null, JSON.stringify(message));
  }
});

const image = (type, size = 4) => new Blob([new Uint8Array(size)], { type });
const taken = (fields) => ({
  image: image('image/webp'),
  width: 520,
  height: 312,
  mark: { x: 0.1, y: 0.2, width: 0.3, height: 0.4 },
  shows: 'abc',
  says: 'def',
  ...fields,
});

test('a photo is taken from the page only as an image of a kind fusen keeps, with numbers in range', () => {
  const whole = taken({ isGap: true });
  const cleaned = cleanPhoto({ ...whole, extra: 1 });
  const jpeg = taken({ image: image('image/jpeg') });
  assert.deepEqual(cleaned, whole);
  assert.equal(cleanPhoto(jpeg).image.type, 'image/jpeg');
  const refused = [
    { image: image('image/svg+xml') },
    { image: image('image/webp', limits.photoKilobytes * 1024 + 1) },
    { image: 'data:image/webp;base64,AAAA' },
    { width: 0 },
    { height: limits.photoSide + 1 },
    { width: 1.5 },
    { mark: { x: 0, y: 0, width: 1.1, height: 0 } },
    { mark: null },
    { shows: 'a'.repeat(limits.photoShowsRunes + 1) },
    { shows: 7 },
    { says: 'a'.repeat(limits.photoShowsRunes + 1) },
    { says: 7 },
  ];
  for (const fields of refused) {
    assert.equal(cleanPhoto(taken(fields)), null, Object.keys(fields)[0]);
  }
  assert.equal(cleanPhoto(null), null);
});

test('the lines of a photo are boxes, at most as many as fusen keeps', () => {
  const line = { x: 0, y: 0, width: 1, height: 1 };
  const many = Array.from({ length: limits.photoLines + 2 }, () => line);
  assert.equal(cleanPhoto(taken({ lines: many })).lines.length, limits.photoLines);
  assert.deepEqual(cleanPhoto(taken({ lines: [{ x: -1 }, line] })).lines, [line]);
  assert.equal('lines' in cleanPhoto(taken({})), false);
});

test('what the page tells it sees of a thing is three short keys', () => {
  // A state of the page is named by a check of its file, which is longer than a key.
  const seen = { shows: 'abc', window: '1280x800', source: 'f'.repeat(64) };
  assert.deepEqual(cleanSeen({ ...seen, extra: 1 }), seen);
  assert.deepEqual(cleanSeen({ ...seen, shows: '' }), { ...seen, shows: '' }, 'a thing that is gone');
  const long = 'a'.repeat(limits.photoShowsRunes + 1);
  const badSources = [
    { ...seen, source: '' },
    { ...seen, source: 'f'.repeat(65) },
  ];
  for (const refused of [null, { shows: 'abc' }, { ...seen, shows: 7 }, { ...seen, window: long }, ...badSources]) {
    assert.equal(cleanSeen(refused), null);
  }
});
