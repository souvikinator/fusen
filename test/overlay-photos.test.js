import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BIG_VIEW,
  candidateOf,
  captionOf,
  CARD_VIEW,
  changesOf,
  photoBook,
  tagOf,
  windowOf,
} from '../web/overlay/photos.js';

const photo = (shows, fields) => ({ id: shows, shows, ...fields });
const message = (id, author, fields) => ({ id, author, ...fields });
const thread = (replies, fields) => ({ id: 'root', author: 'user', status: 'sent', replies, ...fields });

const ONE = photo('one');
const TWO = photo('two');
const THREE = photo('three');

test('each answer with a photo is a change from the photo before it', () => {
  const second = message('a1', 'agent', { photo: TWO });
  const third = message('a2', 'agent', { photo: THREE });
  const replies = [second, message('u', 'user'), message('a0', 'agent'), third];
  assert.deepEqual(changesOf(thread(replies, { photo: ONE })), {
    first: ONE,
    changes: [
      { message: second, before: ONE, after: TWO },
      { message: third, before: TWO, after: THREE },
    ],
  });
  assert.deepEqual(changesOf(thread(replies)), { first: null, changes: [] });
});

test('the newest answer since the latest photo may get the next one, of the state it was written on', () => {
  const newest = message('a2', 'agent', { source: 's2' });
  const replies = [message('a1', 'agent', { source: 's1' }), newest, message('u', 'user')];
  const open = thread(replies, { photo: ONE });
  assert.deepEqual(candidateOf(open), { message: newest, since: 'one', source: 's2' });
  const unstamped = thread([message('a1', 'agent')], { photo: ONE });
  assert.equal(candidateOf(unstamped), null, 'an answer from before answers named their state gets none');
  assert.equal(candidateOf(thread(replies)), null, 'a thread without a first photo gets none');
  assert.equal(candidateOf({ ...open, status: 'resolved' }), null);
  const taken = thread([newest, message('a3', 'agent', { photo: TWO, source: 's3' })], { photo: ONE });
  assert.equal(candidateOf(taken), null, 'an answer before the latest photo gets none');
  const unanswered = thread([message('u', 'user')], { photo: ONE });
  assert.equal(candidateOf(unanswered), null);
});

test('a tab asks for a first photo once, and for a later one once in each load of the page', () => {
  const book = photoBook();
  const posted = thread([]);
  assert.deepEqual(book.requests([posted], 1), [], 'a comment the tab did not post');
  book.want('root');
  assert.deepEqual(book.requests([], 1), []);
  assert.deepEqual(book.requests([posted], 1), [{ id: 'root', for: 'root' }]);
  assert.equal(book.isAsked('root'), true);
  assert.deepEqual(book.requests([posted], 2), [], 'not again after a reload');
  assert.equal(book.isAsked('root'), false);

  const answered = thread([message('a1', 'agent', { source: 's1' })], { photo: ONE });
  const after = [{ id: 'root', for: 'a1', since: 'one', source: 's1' }];
  assert.deepEqual(book.requests([answered], 2), after);
  assert.deepEqual(book.requests([answered], 2), []);
  assert.deepEqual(book.requests([answered], 3), after);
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
