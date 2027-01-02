import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  askOf,
  cleanAnchor,
  cleanBody,
  cleanName,
  countGuest,
  forViewer,
  GUEST_FIELDS,
  HttpError,
  mayAdd,
  mayJoin,
  mayPlace,
  namedBlobs,
  ofCopy,
  parentOf,
  photoSent,
  placeSent,
  RateLimiter,
  versionSeen,
  writeBuckets,
} from '../web/worker/rules.js';
import aheadCases from './rules/guest-ahead.json' with { type: 'json' };
import answerCases from './rules/guest-answers.json' with { type: 'json' };
import anchorCases from './rules/guest-anchor.json' with { type: 'json' };
import askCases from './rules/guest-asks.json' with { type: 'json' };
import copyCases from './rules/guest-copy.json' with { type: 'json' };
import countCases from './rules/guest-count.json' with { type: 'json' };
import guestFields from './rules/guest-fields.json' with { type: 'json' };
import limitCases from './rules/guest-limit.json' with { type: 'json' };
import nameCases from './rules/guest-name.json' with { type: 'json' };
import photoSourceCases from './rules/guest-photo-source.json' with { type: 'json' };
import photoCases from './rules/guest-photo.json' with { type: 'json' };
import placeCases from './rules/guest-place.json' with { type: 'json' };
import replyCases from './rules/guest-replies.json' with { type: 'json' };
import roomCases from './rules/guest-room.json' with { type: 'json' };
import tabCases from './rules/guest-tabs.json' with { type: 'json' };
import textCases from './rules/guest-text.json' with { type: 'json' };
import versionCases from './rules/guest-version.json' with { type: 'json' };
import visibilityCases from './rules/guest-visibility.json' with { type: 'json' };
import writeLimitCases from './rules/guest-write-limit.json' with { type: 'json' };

// A list repeats as a whole, as a text does.
const repeated = ({ $repeat: once, times }) =>
  Array.isArray(once) ? Array.from({ length: times }, () => expand(once)).flat() : once.repeat(times);

// Cases shared with internal/server/guest_rules_test.go.
function expand(value) {
  if (Array.isArray(value)) {
    return value.map((item) => expand(item));
  }
  if (typeof value !== 'object' || value === null) {
    return value;
  }
  if ('$repeat' in value) {
    return repeated(value);
  }
  if ('$join' in value) {
    return value.$join.map((part) => expand(part)).join('');
  }
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, expand(item)]));
}

const refused = (run) => {
  try {
    run();
  } catch (error) {
    assert.ok(error instanceof HttpError, `threw ${error}`);
    return { status: error.status, message: error.message };
  }
  return { status: 0 };
};

const refusal = (run) => refused(run).status;

test('what a guest may say is the same as on the wifi link', () => {
  for (const { name, body, expect } of textCases) {
    if (expect.status) {
      assert.equal(
        refusal(() => cleanBody(expand(body))),
        expect.status,
        name,
      );
    } else {
      assert.equal(cleanBody(expand(body)), expand(expect.text), name);
    }
  }
});

test('a guest name is cleaned like on the wifi link', () => {
  for (const { name, input, expect } of nameCases) {
    assert.equal(cleanName(expand(input)), expand(expect), name);
  }
});

test('an anchor is cleaned like on the wifi link', () => {
  for (const { name, anchor, expect } of anchorCases) {
    if (expect.status) {
      assert.equal(
        refusal(() => cleanAnchor(expand(anchor))),
        expect.status,
        name,
      );
    } else {
      assert.deepEqual(cleanAnchor(expand(anchor)), expand(expect.anchor), name);
    }
  }
});

const byName = (a, b) => a.localeCompare(b);

const shown = (thread) => ({ id: thread.id, mine: thread.mine, status: thread.status });

test('a guest sees what they see on the wifi link', () => {
  const allowed = new Set([...guestFields, 'replies']);
  for (const { name, viewer, threads, expect } of visibilityCases) {
    const seen = forViewer(threads, viewer, false);
    const got = seen.map((thread) => ({ ...shown(thread), replies: thread.replies.map((reply) => shown(reply)) }));
    assert.deepEqual(got, expect, name);
    const comments = seen.flatMap((thread) => [thread, ...thread.replies]);
    for (const comment of comments) {
      const leaked = Object.keys(comment).filter((field) => !allowed.has(field));
      assert.deepEqual(leaked, [], `${name}: ${comment.id} gives a guest fields outside the allowlist`);
    }
  }
});

test('a guest is told a thread’s changes like on the wifi link', () => {
  for (const { name, copy, thread, expect } of aheadCases) {
    for (const isOwner of [false, true]) {
      const [seen] = forViewer([thread], 'g1', isOwner, copy);
      const photos = [seen.photo, ...(seen.changes ?? []).map((change) => change.photo)];
      assert.deepEqual(
        photos.map(({ id }) => id),
        expect,
        name,
      );
      const fields = new Set((seen.changes ?? []).flatMap((change) => Object.keys(change)));
      assert.equal(fields.has('aheadOf') || fields.has('source'), false, name);
    }
  }
});

test('a guest gets exactly the shared fields', () => {
  const worked = new Set(['mine']);
  const copied = guestFields.filter((field) => !worked.has(field));
  assert.deepEqual([...GUEST_FIELDS].toSorted(byName), copied.toSorted(byName));
  const at = '2026-12-03T10:00:00.000Z';
  const everything = {
    id: 'c_1',
    pageId: 'p_1',
    parentId: null,
    author: 'guest',
    body: 'x',
    anchor: null,
    status: 'resolved',
    private: false,
    ask: true,
    askId: 'c_0',
    guestName: 'Ana',
    guestId: 'g1',
    withdrawn: true,
    createdAt: at,
    sentAt: at,
    deliveredAt: at,
    unansweredAt: at,
    resolvedAt: at,
    photo: { id: 'f' },
    changes: [{ photo: { id: 'g' }, source: 's' }],
    isHeld: true,
    replies: [{ id: 'c_2', author: 'user', createdAt: at }],
  };
  const [seen] = forViewer([everything], 'g1', false, 2);
  assert.deepEqual(Object.keys(seen).toSorted(byName), [...guestFields, 'replies'].toSorted(byName));
});

test('a guest’s place is checked like on the wifi link', () => {
  for (const { name, expect, ...sent } of placeCases) {
    let kept = null;
    const status = refusal(() => {
      kept = placeSent(expand(sent));
    });
    assert.deepEqual({ status, kept: kept !== null }, { status: expect.status ?? 0, kept: Boolean(expect.kept) }, name);
  }
});

test('a guest’s place on another copy is refused like on the wifi link', () => {
  for (const { name, copy, place, expect } of copyCases) {
    const status = refusal(() => mayPlace(place && { source: place }, copy));
    assert.equal(status, expect.allowed ? 0 : expect.status, name);
  }
});

test('a reply takes no place of its own, as on the laptop', () => {
  const parent = { thread: { id: 'c_1' } };
  assert.equal(
    refusal(() => mayPlace({ source: 'one' }, 'one', parent)),
    400,
  );
  assert.equal(
    refusal(() => mayPlace(null, 'one', parent)),
    0,
  );
});

test('a guest’s photo is checked like on the wifi link', () => {
  for (const { name, photo, expect } of photoCases) {
    assert.equal(
      refusal(() => photoSent(expand(photo))),
      expect.status ?? 0,
      name,
    );
  }
});

test('a guest’s photo keeps what its thing said', () => {
  const [{ photo }] = photoCases;
  assert.equal(photoSent({ ...expand(photo), says: 'abc' }).facts.says, 'abc');
});

test('a guest may reply only to what they see, like on the wifi link', () => {
  for (const { name, threads, parent, expect } of replyCases) {
    const status = refusal(() => parentOf(threads, parent, false));
    assert.equal(status, expect.allowed ? 0 : expect.status, name);
  }
});

test('guest comments are counted like on the wifi link', () => {
  for (const { name, viewer, threads, expect } of countCases) {
    assert.deepEqual(countGuest(threads, viewer), { all: expect.count, own: expect.mine }, name);
  }
});

test('a guest has the same room to comment as on the wifi link', () => {
  for (const { name, viewer, threads, expect, ...limits } of roomCases) {
    assert.deepEqual(
      refused(() => mayAdd({ threads: expand(threads), places: {} }, viewer, limits)),
      expect,
      name,
    );
  }
});

test('where comments are on the page takes room too', () => {
  const places = { c_1: { source: 'one', file: 'one', memory: { words: 'a'.repeat(8 * 1024 * 1024) } } };
  const got = refused(() => mayAdd({ threads: [], places }, 'ana', { commentsPerPage: 100, commentsPerGuest: 100 }));
  assert.equal(got.status, 429);
});

test('a guest may open as many tabs as on the wifi link', () => {
  for (const { name, open, guest, expect, ...limits } of tabCases) {
    assert.deepEqual(
      refused(() => mayJoin(open, guest, limits)),
      expect,
      name,
    );
  }
});

test('only the owner asks the agent, like on the wifi link', () => {
  for (const { name, viewer, input, expect } of askCases) {
    let got = {};
    const status = refusal(() => {
      const { isAsked, isPrivate } = askOf(input, viewer === 'owner');
      got = { ask: isAsked, private: isPrivate };
    });
    assert.deepEqual({ status: status || 200, ...got }, expect, name);
  }
});

function passes({ calls, seconds = [] }, bucketsOf) {
  const limiter = new RateLimiter();
  return calls.map((caller, i) => limiter.allow((seconds[i] ?? 0) * 1000, ...bucketsOf(caller)));
}

test('a page takes the same comments per minute as on the wifi link', () => {
  for (const { name, perMinute, expect, ...run } of limitCases) {
    const got = passes(run, (key) => [{ key, perMinute }]);
    assert.deepEqual(got, expect, name);
  }
});

test('a guest writes as many comments per minute as on the wifi link', () => {
  for (const { name, perMinute, perGuestPerMinute, expect, ...run } of writeLimitCases) {
    const limits = { commentsPerMinute: perMinute, commentsPerGuestPerMinute: perGuestPerMinute };
    const got = passes(run, (guest) => writeBuckets('p_1', guest, limits));
    assert.deepEqual(got, expect, name);
  }
});

test('what a link is told of the copy it shows', () => {
  for (const { name, source, fileCheck, told } of versionCases) {
    const page = { version: 2, published_at: 'then', source, file_check: fileCheck };
    assert.deepEqual(versionSeen(page), { number: 2, createdAt: 'then', ...told }, name);
  }
});

test('a place that names its file names no reading', () => {
  const places = [{ file: '1x2y' }, { reading: 'abc' }];
  assert.deepEqual(namedBlobs([], places).readings, ['abc']);
});

test('a guest’s photo is of the copy the link shows, like on the wifi link', () => {
  for (const { name, sent, copy, expect } of photoSourceCases) {
    assert.equal(ofCopy({ source: sent }, copy).source, expect, name);
  }
});

test('a change names no answer a link isn’t told of, like on the wifi link', () => {
  for (const { name, isOwner, thread, expect } of answerCases) {
    const [seen] = forViewer([thread], 'g1', isOwner, 1);
    const answers = seen.changes.map((change) => change.answer ?? '');
    assert.deepEqual(answers, expect, name);
  }
});
