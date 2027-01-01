import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BIG_VIEW,
  captionOf,
  CARD_VIEW,
  changeRequestOf,
  changesOf,
  photoBook,
  tagOf,
  windowOf,
} from '../web/overlay/photos.js';
import { isChangeDue } from '../web/overlay/photo.js';

const photo = (shows, fields) => ({ id: shows, shows, ...fields });
const message = (id, author, fields) => ({ id, author, ...fields });
const thread = (replies, fields) => ({ id: 'root', author: 'user', status: 'sent', replies, ...fields });

const ONE = photo('one');
const TWO = photo('two');
const THREE = photo('three');

const T1 = '2027-01-01T10:00:00.000Z';
const T2 = '2027-01-01T11:00:00.000Z';
const T3 = '2027-01-01T12:00:00.000Z';
const change = (after, createdAt, answer) => ({ photo: after, createdAt, ...(answer && { answer }) });

test('a thread’s changes are its list, each from the photo before it, with the answer it names', () => {
  const answer = message('a1', 'agent');
  const list = [change(TWO, T1), change(THREE, T2, 'a1'), change(ONE, T3, 'gone')];
  assert.deepEqual(changesOf(thread([answer], { photo: ONE, changes: list })), {
    first: ONE,
    changes: [
      { message: undefined, before: ONE, after: TWO, createdAt: T1 },
      { message: answer, before: TWO, after: THREE, createdAt: T2 },
      { message: undefined, before: THREE, after: ONE, createdAt: T3 },
    ],
  });
  assert.deepEqual(changesOf(thread([answer], { photo: ONE })), { first: ONE, changes: [] });
  assert.deepEqual(changesOf(thread([answer])), { first: null, changes: [] });
});

const answered = (fields) => message('a2', 'agent', { source: 's2', createdAt: T2, ...fields });

test('the newest answer may get the next change, on the state it was written on', () => {
  const older = message('a1', 'agent', { source: 's2', createdAt: T1 });
  const open = thread([older, answered(), message('u', 'user')], { photo: ONE });
  assert.deepEqual(changeRequestOf(open, 's2'), {
    id: 'root',
    for: 'root a2',
    after: 'one',
    shows: 'one',
    says: undefined,
    isGap: false,
    source: 's2',
    answer: 'a2',
  });
  const later = thread([answered()], { photo: ONE, changes: [change(TWO, T1)] });
  assert.equal(changeRequestOf(later, 's2').after, 'two', 'after the latest photo');
});

const loose = (fields) => ({
  id: 'root',
  for: 'root ',
  after: 'one',
  shows: 'one',
  says: 'what',
  isGap: false,
  source: 's2',
  ...fields,
});
const SAID = photo('one', { says: 'what' });

test('with no answer waiting, a change is asked for with what the latest photo tells', () => {
  for (const replies of [[], [message('u', 'user')]]) {
    const open = thread(replies, { photo: SAID });
    assert.deepEqual(changeRequestOf(open, 's2'), loose());
  }
  const gone = photo('two', { says: '', isGap: true });
  const removed = thread([], { photo: SAID, changes: [change(gone, T1)] });
  assert.deepEqual(changeRequestOf(removed, 's2'), loose({ after: 'two', shows: 'two', says: '', isGap: true }));
});

const answerAsked = (replies, fields, source = 's2') => {
  const open = thread(replies, { photo: SAID, ...fields });
  return changeRequestOf(open, source).answer;
};

test('an answer waits only on the state it was written on, after the latest change, and unnamed', () => {
  assert.equal(answerAsked([answered()], {}, 's3'), undefined);
  const unstamped = answered({ source: undefined });
  assert.equal(answerAsked([unstamped]), undefined);
  const named = { changes: [change(TWO, T1, 'a2'), change(THREE, T2)] };
  assert.equal(answerAsked([answered()], named), undefined, 'an answer that has its change');
  const past = { changes: [change(TWO, T3)] };
  assert.equal(answerAsked([answered()], past), undefined, 'an answer from before the latest change');
});

test('no change is asked for a resolved thread, one without a first photo, or by a tab that takes none', () => {
  const open = thread([], { photo: SAID });
  assert.equal(changeRequestOf(open, null), null);
  assert.equal(changeRequestOf({ ...open, status: 'resolved' }, 's2'), null);
  const bare = thread([answered()]);
  assert.equal(changeRequestOf(bare, 's2'), null);
});

const seen = (fields) => ({ isGap: false, isSure: true, shows: 'one', says: 'what', ...fields });

test('after an answer a change is due when the area shows something else', () => {
  const asked = loose({ answer: 'a2' });
  assert.equal(isChangeDue(asked, seen()), false);
  assert.equal(isChangeDue(asked, seen({ says: 'other' })), false);
  assert.equal(isChangeDue(asked, seen({ shows: 'two' })), true);
});

test('with no answer a change is due when the thing says something else, is gone or is back', () => {
  assert.equal(isChangeDue(loose(), seen({ shows: 'two' })), false, 'another window shows the area differently');
  assert.equal(isChangeDue(loose(), seen({ says: 'other' })), true);
  assert.equal(isChangeDue(loose(), seen({ says: 'other', isSure: false })), false, 'it may be another thing');
  const gone = seen({ isGap: true, says: '', isSure: undefined });
  assert.equal(isChangeDue(loose(), gone), true);
  const after = loose({ says: '', isGap: true });
  assert.equal(isChangeDue(after, gone), false, 'still gone');
  assert.equal(isChangeDue(after, seen()), true, 'back');
});

test('a tab asks for a first photo once, and for a change once in each load of the page', () => {
  const book = photoBook();
  const posted = thread([]);
  assert.deepEqual(book.requests([posted], 1, 's2'), [], 'a comment the tab did not post');
  book.want('root');
  assert.deepEqual(book.requests([], 1, 's2'), []);
  const first = { id: 'root', for: 'root' };
  assert.deepEqual(book.requests([posted], 1, 's2'), [first]);
  assert.deepEqual(book.asked('root'), first);
  assert.deepEqual(book.requests([posted], 2, 's2'), [], 'not again after a reload');
  assert.equal(book.asked('root'), undefined);

  const unchanged = thread([], { photo: ONE });
  assert.equal(book.requests([unchanged], 2, 's2').length, 1);
  const waiting = thread([answered()], { photo: ONE });
  const [request] = book.requests([waiting], 2, 's2');
  assert.deepEqual(book.asked('root a2'), request, 'an answer that came is asked about in the same load');
  assert.deepEqual(book.requests([waiting], 2, 's2'), []);
  assert.deepEqual(book.requests([waiting], 3, 's2'), [request]);
  const both = book.requests([unchanged], 3, 's2').map((next) => next.for);
  assert.deepEqual(both, ['root ']);
});

test('changes with and without an answer are counted and captioned alike', () => {
  const answer = message('a1', 'agent');
  const gone = photo('b', { isGap: true });
  const list = [change(TWO, T1), change(gone, T2, 'a1'), change(THREE, T3)];
  const { changes } = changesOf(thread([answer], { photo: ONE, changes: list }));
  assert.equal(tagOf(changes, 2), 'Removed');
  assert.equal(captionOf(changes), '3 changes, before and after');
});

test('a change is named by its place, and a removal by what it is', () => {
  const changed = { after: photo('a') };
  const removed = { after: photo('b', { isGap: true }) };
  assert.equal(tagOf([changed], 1), 'Changed');
  assert.equal(tagOf([changed, changed], 2), 'Change 2');
  assert.equal(tagOf([changed, removed], 2), 'Removed');
  assert.equal(captionOf([changed]), '1 change, before and after');
  assert.equal(captionOf([removed, changed]), '2 changes, before and after');
  assert.equal(captionOf([changed, removed]), 'Removed, before and after');
});

const shot = (mark, fields) => ({ width: 720, height: 600, mark, ...fields });
const percent = (value) => Math.round(value * 100) / 100;
const roundedSide = ([side, value]) => [side, percent(value)];
const rounded = (box) => {
  const sides = Object.entries(box);
  const shown = sides.map((side) => roundedSide(side));
  return Object.fromEntries(shown);
};

test('a photo is shown through a window around its mark', () => {
  const view = windowOf(shot({ x: 0.5, y: 0.5, width: 0.1, height: 0.1 }), CARD_VIEW);
  assert.equal(percent(view.ratio), percent(360 / 201.6));
  assert.deepEqual(rounded(view.image), { width: 200, left: -60, top: -113.69 });
  assert.deepEqual(rounded(view.mark), { left: 40, top: 35.12, width: 20, height: 29.76 });
});

test('the window stays inside the photo', () => {
  const view = windowOf(shot({ x: 0, y: 0.95, width: 0.05, height: 0.05 }), CARD_VIEW);
  assert.deepEqual(rounded(view.image), { width: 200, left: 0, top: -197.62 });
});

test('a mark too big for the window is shown from just before it', () => {
  const view = windowOf(shot({ x: 0.2, y: 0.2, width: 0.7, height: 0.6 }), CARD_VIEW);
  assert.deepEqual(rounded(view.image), { width: 200, left: -33.33, top: -47.62 });
});

test('the big view shows more, and a small photo is shown whole', () => {
  assert.equal(windowOf(shot({ x: 0, y: 0, width: 0, height: 0 }), BIG_VIEW).ratio, 520 / 312);
  const small = windowOf({ width: 300, height: 100, mark: { x: 0, y: 0, width: 1, height: 1 } }, CARD_VIEW);
  assert.deepEqual([small.ratio, small.image.width], [3, 100]);
});

test('each line of selected words is placed like the mark', () => {
  const line = { x: 0.5, y: 0.5, width: 0.1, height: 0.1 };
  const view = windowOf(shot(line, { lines: [line] }), CARD_VIEW);
  assert.deepEqual(view.lines, [view.mark]);
});
