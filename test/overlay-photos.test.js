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

const answered = () => message('a2', 'agent', { source: 's2', createdAt: T2 });

const asked = (fields) => ({
  id: 'root',
  after: 'one',
  says: 'what',
  isGap: false,
  shownBy: 's1',
  source: 's2',
  ...fields,
});
const SAID = photo('one', { says: 'what', source: 's1' });

test('a change is asked for with what the latest photo tells', () => {
  for (const replies of [[], [message('u', 'user')]]) {
    const open = thread(replies, { photo: SAID });
    assert.deepEqual(changeRequestOf(open, 's2'), asked());
  }
  const gone = photo('two', { says: '', isGap: true, source: 's2' });
  const removed = thread([], { photo: SAID, changes: [change(gone, T1)] });
  assert.deepEqual(
    changeRequestOf(removed, 's3'),
    asked({ after: 'two', says: '', isGap: true, shownBy: 's2', source: 's3' }),
  );
});

test('a thread is asked about also while its latest photo is of the state shown, for the page to tell what it sees', () => {
  const open = thread([], { photo: photo('one', { says: 'what', source: 's2' }) });
  assert.deepEqual(changeRequestOf(open, 's2'), asked({ shownBy: 's2' }));
});

test('an answer changes nothing of what is asked', () => {
  const answeredThread = thread([answered()], { photo: SAID });
  assert.deepEqual(changeRequestOf(answeredThread, 's2'), asked());
});

test('no change is asked for a resolved thread, one without a first photo, or by a tab that takes none', () => {
  const open = thread([], { photo: SAID });
  assert.equal(changeRequestOf(open, null), null);
  assert.equal(changeRequestOf({ ...open, status: 'resolved' }, 's2'), null);
  const bare = thread([answered()]);
  assert.equal(changeRequestOf(bare, 's2'), null);
});

test('an answer goes with the request it answers, not with a later one of the same thread', () => {
  const book = photoBook();
  const [stale] = book.requests([thread([], { photo: SAID })], 1, 's2');
  const [again] = book.requests([thread([], { photo: SAID })], 2, 's2');
  const changed = thread([], { photo: SAID, changes: [change(photo('two', { source: 's2' }), T2)] });
  const [tell] = book.requests([changed], 2, 's2');
  assert.equal(book.answered(stale.ask), undefined, 'asked in a load that is gone');
  assert.deepEqual(book.answered(tell.ask), tell);
  assert.deepEqual(book.answered(again.ask), again);
});

const LOOK = { shows: 'black', window: '1280x800', source: 's1' };
const now = (fields) => ({
  isGap: false,
  isSure: true,
  says: 'what',
  shows: 'black',
  window: '1280x800',
  source: 's2',
  ...fields,
});
const GONE = now({ isGap: true, says: '', shows: '', isSure: undefined });
const GREEN = { shows: 'green' };

test('when a change is due', () => {
  const [last, removed] = [asked({ seen: LOOK }), asked({ seen: LOOK, says: '', isGap: true })];
  const cases = [
    ['nothing differs', last, now(), false],
    ['it says something else', last, now({ says: 'other' }), true],
    ['it says something else in another window', last, now({ says: 'other', window: '600x800' }), true],
    ['it may be another thing', last, now({ says: 'other', isSure: false }), false],
    ['it is gone', last, GONE, true],
    ['it is still gone', removed, GONE, false],
    ['it is back', removed, now(), true],
    ['it looks different in a window of the same size', last, now(GREEN), true],
    ['it looks different in another window', last, now({ ...GREEN, window: '600x800' }), false],
    ['it looks different and may be another thing', last, now({ ...GREEN, isSure: false }), false],
    ['the tab saw nothing of it before', asked(), now(GREEN), false],
    ['it looks different on the state it was last seen on', last, now({ ...GREEN, source: 's1' }), false],
    ['the latest photo is of the state shown', asked({ seen: LOOK, shownBy: 's2' }), now({ says: 'other' }), false],
  ];
  for (const [name, request, page, isDue] of cases) {
    assert.equal(isChangeDue(request, page), isDue, name);
  }
});

test('a tab asks for a first photo once, and again for a change only when what it would ask differs', () => {
  const book = photoBook();
  const posted = thread([]);
  assert.deepEqual(book.requests([posted], 1, 's2'), [], 'a comment the tab did not post');
  book.want('root');
  assert.deepEqual(book.requests([], 1, 's2'), []);
  const [first] = book.requests([posted], 1, 's2');
  assert.deepEqual(first, { id: 'root', ask: first.ask });
  assert.deepEqual(book.answered(first.ask), first);
  assert.equal(book.answered(first.ask), undefined, 'an answer nothing was asked for');
  assert.deepEqual(book.requests([posted], 2, 's2'), [], 'not again after a reload');

  const unchanged = thread([], { photo: SAID });
  const [plain] = book.requests([unchanged], 2, 's2');
  assert.deepEqual(book.requests([unchanged], 2, 's2'), []);
  const waiting = thread([answered()], { photo: SAID });
  assert.deepEqual(book.requests([waiting], 2, 's2'), [], 'an answer asks nothing');
  const changed = thread([], { photo: SAID, changes: [change(photo('two', { source: 's2' }), T2)] });
  const [next] = book.requests([changed], 2, 's2');
  assert.equal(next.after, 'two');
  // Each answer goes with what was asked then.
  assert.deepEqual(book.answered(plain.ask), plain);
  assert.deepEqual(book.answered(next.ask), next);
  assert.equal(book.requests([changed], 3, 's3').length, 1, 'asked again in a new load');
});

test('what the page saw of a thread last goes with the next request for it, across loads of the page', () => {
  const book = photoBook();
  const open = thread([], { photo: SAID });
  const saw = { shows: 'black', window: '1280x800', source: 's1' };
  const [first] = book.requests([open], 1, 's1');
  assert.equal(first.seen, undefined);
  book.answered(first.ask, saw);
  const [second] = book.requests([open], 2, 's2');
  assert.deepEqual(second.seen, saw);
  book.answered(second.ask, null);
  assert.deepEqual(book.requests([open], 3, 's3')[0].seen, second.seen, 'a thing not seen tells nothing');
});

test('what the page saw of a thread it just posted is kept too', () => {
  const book = photoBook();
  book.want('root');
  const [first] = book.requests([thread([])], 1, 's1');
  book.answered(first.ask, { shows: 'black', window: '1280x800' });
  assert.equal(book.requests([thread([], { photo: SAID })], 1, 's1')[0].seen.shows, 'black');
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
