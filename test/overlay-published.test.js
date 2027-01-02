import assert from 'node:assert/strict';
import { test } from 'node:test';
import { publishedNow, waitingText } from '../web/overlay/published.js';

const place = (name, fields) => ({ name, state: 'off', warnings: [], ...fields });
const live = (name, version, fields) => place(name, { state: 'live', version, ...fields });
const sharing = (targets, isChanged = false) => ({ version: { number: 2 }, changed: isChanged, targets });

const unpublished = (isChanged, drift) => publishedNow(sharing([live('wifi', 2)], isChanged), drift, []).unpublished;
const behind = (...targets) => publishedNow(sharing(targets), 0, []).behind;
const stuck = (...targets) => publishedNow(sharing(targets), 0, []).stuck;

const QUIET = { isLive: false, version: null, unpublished: null, behind: '', stuck: null, held: 0 };

test('until the server has answered, the toolbar says nothing about sharing', () => {
  assert.deepEqual(publishedNow(null, null, []), QUIET);
});

test('a page nobody can reach has no version people see, and nothing unpublished', () => {
  const nowhere = { version: { number: 2 }, changed: null, targets: [place('wifi'), place('gist')] };
  assert.deepEqual(publishedNow(nowhere, null, []), QUIET);
  const lost = { ...nowhere, targets: [place('cloudflare', { state: 'paused', version: 2 })] };
  assert.deepEqual(publishedNow(lost, null, []), { ...QUIET, stuck: 'the Cloudflare link doesn’t work' });
});

test('a place that is on counts as shared even when fusen kept no version', () => {
  const kept = { version: null, changed: null, targets: [live('gist', 1)] };
  const { isLive, version } = publishedNow(kept, null, []);
  assert.deepEqual({ isLive, version }, { isLive: true, version: null });
});

test('the server says whether the page changed, and the page how much', () => {
  assert.equal(unpublished(true, 3), 3);
  assert.equal(unpublished(true, 0), 1, 'only a style changed');
  assert.equal(unpublished(true, null), 1, 'published from another browser');
  assert.equal(unpublished(false, 3), 0);
  assert.equal(unpublished(null, 3), 3, 'the server couldn’t compare');
});

test('places on an older version are named, and those that are off are not', () => {
  assert.equal(behind(live('wifi', 2), live('cloudflare', 1), live('gist', 1)), 'Cloudflare or GitHub gist');
  assert.equal(behind(live('wifi', 2), place('gist', { version: 1 })), '');
});

test('a wifi link that is paused or moved is what the Share icon warns about', () => {
  assert.equal(stuck(live('gist', 2), place('wifi', { state: 'paused' })), 'Same wifi is paused');
  assert.equal(stuck(live('wifi', 2, { addressChanged: true })), 'Same wifi has a new address');
  assert.equal(stuck(live('wifi', 2)), null);
});

test('what waits to be published is said as changes, held comments or both', () => {
  assert.equal(waitingText({ unpublished: 3, held: 0 }), '3 changes not published');
  assert.equal(waitingText({ unpublished: 3, held: 1 }), '3 changes and 1 comment not published');
  assert.equal(waitingText({ unpublished: 1, held: 2 }), '1 change and 2 comments not published');
  assert.equal(waitingText({ unpublished: 0, held: 1 }), '1 comment not published');
  assert.equal(waitingText({ unpublished: null, held: 2 }), '2 comments not published');
});

const held = (fields) => ({ isHeld: true, status: 'posted', ...fields });

test('the held comments that wait are the open ones, while the page is shared', () => {
  const closed = [held({ status: 'resolved' }), held({ withdrawn: true }), { status: 'posted' }];
  const threads = [held(), held({ status: 'sent' }), ...closed];
  const shared = sharing([live('wifi', 2)]);
  const nowhere = sharing([place('wifi')]);
  assert.equal(publishedNow(shared, 0, threads).held, 2);
  assert.equal(publishedNow(nowhere, 0, threads).held, 0);
});
