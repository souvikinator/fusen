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
import { isChangeDue, isPhotoDue } from '../web/overlay/photo.js';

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

const answered = () => message('a2', 'agent', { source: 's2', createdAt: T2 });

const asked = (fields) => ({
  id: 'root',
  after: 'one',
  says: 'what',
  isGap: false,
  source: 's2',
  isForCopy: false,
  ...fields,
});
const SAID = photo('one', { says: 'what', source: 's1' });

test('a change is asked for with what the latest photo tells', () => {
  for (const replies of [[], [message('u', 'user')]]) {
    const open = thread(replies, { photo: SAID });
    assert.deepEqual(changeRequestOf(open, { source: 's2' }), asked());
  }
  const gone = photo('two', { says: '', isGap: true, source: 's2' });
  const removed = thread([], { photo: SAID, changes: [change(gone, T1)] });
  assert.deepEqual(
    changeRequestOf(removed, { source: 's3' }),
    asked({ after: 'two', says: '', isGap: true, source: 's3' }),
  );
});

test('nothing is asked while the latest photo is of the state the tab shows', () => {
  const open = thread([], { photo: SAID });
  assert.equal(changeRequestOf(open, { source: 's1' }), null);
  const changed = thread([], { photo: SAID, changes: [change(photo('two', { source: 's2' }), T1)] });
  assert.equal(changeRequestOf(changed, { source: 's2' }), null);
  assert.equal(changeRequestOf(changed, { source: 's1' }).after, 'two', 'the page is put back');
});

test('an answer changes nothing of what is asked', () => {
  const answeredThread = thread([answered()], { photo: SAID });
  assert.deepEqual(changeRequestOf(answeredThread, { source: 's2' }), asked());
});

test('no change is asked for a resolved thread, one without a first photo, or by a tab that takes none', () => {
  const open = thread([], { photo: SAID });
  assert.equal(changeRequestOf(open, { source: null }), null);
  assert.equal(changeRequestOf({ ...open, status: 'resolved' }, { source: 's2' }), null);
  const bare = thread([answered()]);
  assert.equal(changeRequestOf(bare, { source: 's2' }), null);
});

test('a thing whose latest photo links do not get is photographed once its state is published', () => {
  const held = photo('one', { says: 'what', source: 's1', isHeld: true });
  const isAsked = (first, states) => changeRequestOf(thread([], { photo: first }), states).isForCopy;
  assert.equal(isAsked(held, { source: 's2', published: 's1' }), false, 'the tab shows a draft');
  assert.equal(isAsked(held, { source: 's2' }), false, 'nothing is published');
  assert.equal(isAsked(held, { source: 's2', published: 's2' }), true);
  assert.equal(isAsked({ ...held, onCopy: photo('two') }, { source: 's2', published: 's2' }), false, 'they have one');
  assert.equal(isAsked(SAID, { source: 's2', published: 's2' }), false, 'the photo is published');

  const book = photoBook();
  const threads = [thread([], { photo: held })];
  book.requests(threads, 1, { source: 's2', published: 's1' });
  assert.equal(book.requests(threads, 1, { source: 's2', published: 's1' }).length, 0);
  assert.equal(book.requests(threads, 1, { source: 's2', published: 's2' }).length, 1, 'a publish loads no page');
});

test('an answer goes with the request it answers, not with a later one of the same thread', () => {
  const book = photoBook();
  const [stale] = book.requests([thread([], { photo: SAID })], 1, { source: 's2' });
  const [again] = book.requests([thread([], { photo: SAID })], 2, { source: 's2' });
  const changed = thread([], { photo: SAID, changes: [change(photo('two', { source: 's1' }), T2)] });
  const [next] = book.requests([changed], 2, { source: 's2' });
  assert.equal(book.answered(stale.ask), undefined, 'asked in a load that is gone');
  assert.deepEqual(book.answered(next.ask), next);
  assert.deepEqual(book.answered(again.ask), again);
});

const now = (fields) => ({ isGap: false, isSure: true, says: 'what', source: 's2', ...fields });
const GONE = now({ isGap: true, says: '', isSure: undefined });

test('a change is due when the thing says something else, is gone or is back', () => {
  const [last, removed] = [asked(), asked({ says: '', isGap: true })];
  const cases = [
    ['nothing differs', last, now(), false],
    ['it says something else', last, now({ says: 'other' }), true],
    ['it may be another thing', last, now({ says: 'other', isSure: false }), false],
    ['it is gone', last, GONE, true],
    ['it is still gone', removed, GONE, false],
    ['it is back', removed, now(), true],
  ];
  for (const [name, request, page, isDue] of cases) {
    assert.equal(isChangeDue(request, page), isDue, name);
  }
});

test('a first photo is always due, and one for links also of a thing that is as it was', () => {
  const unsure = now({ isSure: false });
  assert.equal(isPhotoDue({ id: 'root', source: 's1' }, now()), true);
  assert.equal(isPhotoDue(asked(), now()), false);
  assert.equal(isPhotoDue(asked({ isForCopy: true }), now()), true);
  assert.equal(isPhotoDue(asked({ isForCopy: true }), unsure), false, 'it may be another thing');
  assert.equal(isPhotoDue(asked({ says: '', isGap: true, isForCopy: true }), GONE), true);
});

test('a tab asks for a first photo until the thread has one, and again for a change only when what it would ask differs', () => {
  const book = photoBook();
  const posted = thread([]);
  assert.deepEqual(book.requests([posted], 1, { source: 's2' }), [], 'a comment the tab did not post');
  book.want('root', 's1');
  assert.deepEqual(book.requests([], 1, { source: 's2' }), []);
  const [first] = book.requests([posted], 1, { source: 's2' });
  assert.deepEqual(first, { id: 'root', source: 's1', ask: first.ask }, 'with the state it was posted on');
  assert.deepEqual(book.answered(first.ask), first);
  assert.equal(book.answered(first.ask), undefined, 'an answer nothing was asked for');
  assert.deepEqual(book.requests([posted], 1, { source: 's2' }), [], 'once in a load of the page');
  const [lost] = book.requests([posted], 2, { source: 's2' });
  assert.equal(lost.id, 'root', 'again after a reload, while none has come');
  assert.equal(lost.after, undefined);
  assert.equal(lost.source, 's1', 'not the state shown now');

  const unchanged = thread([], { photo: SAID });
  const [plain] = book.requests([unchanged], 2, { source: 's2' });
  assert.deepEqual(book.requests([unchanged], 2, { source: 's2' }), []);
  const waiting = thread([answered()], { photo: SAID });
  assert.deepEqual(book.requests([waiting], 2, { source: 's2' }), [], 'an answer asks nothing');
  const changed = thread([], { photo: SAID, changes: [change(photo('two', { source: 's1' }), T2)] });
  const [next] = book.requests([changed], 2, { source: 's2' });
  assert.equal(next.after, 'two');
  // Each answer goes with what was asked then.
  assert.deepEqual(book.answered(plain.ask), plain);
  assert.deepEqual(book.answered(next.ask), next);
  assert.equal(book.requests([changed], 3, { source: 's3' }).length, 1, 'asked again in a new load');
});

test('changes with and without an answer are counted and captioned alike', () => {
  const answer = message('a1', 'agent');
  const gone = photo('b', { isGap: true });
  const list = [change(TWO, T1), change(gone, T2, 'a1'), change(THREE, T3)];
  const { changes } = changesOf(thread([answer], { photo: ONE, changes: list }));
  assert.equal(tagOf(changes, 2), 'Removed or moved');
  assert.equal(captionOf(changes), '3 changes, before and after');
});

test('a change is named by its place, and a removal by what it is', () => {
  const changed = { after: photo('a') };
  const removed = { after: photo('b', { isGap: true }) };
  assert.equal(tagOf([changed], 1), 'Changed');
  assert.equal(tagOf([changed, changed], 2), 'Change 2');
  assert.equal(tagOf([changed, removed], 2), 'Removed or moved');
  assert.equal(captionOf([changed]), '1 change, before and after');
  assert.equal(captionOf([removed, changed]), '2 changes, before and after');
  assert.equal(captionOf([changed, removed]), 'Removed or moved, before and after');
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
