import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  askOf,
  cleanAnchor,
  cleanBody,
  cleanName,
  countGuest,
  forViewer,
  HttpError,
  mayAdd,
  mayJoin,
  parentOf,
  RateLimiter,
  writeBuckets,
} from '../web/worker/rules.js';
import anchorCases from './rules/guest-anchor.json' with { type: 'json' };
import askCases from './rules/guest-asks.json' with { type: 'json' };
import countCases from './rules/guest-count.json' with { type: 'json' };
import limitCases from './rules/guest-limit.json' with { type: 'json' };
import nameCases from './rules/guest-name.json' with { type: 'json' };
import replyCases from './rules/guest-replies.json' with { type: 'json' };
import roomCases from './rules/guest-room.json' with { type: 'json' };
import tabCases from './rules/guest-tabs.json' with { type: 'json' };
import textCases from './rules/guest-text.json' with { type: 'json' };
import visibilityCases from './rules/guest-visibility.json' with { type: 'json' };
import writeLimitCases from './rules/guest-write-limit.json' with { type: 'json' };

// Cases shared with internal/server/guest_rules_test.go.
function expand(value) {
  if (Array.isArray(value)) {
    return value.map((item) => expand(item));
  }
  if (typeof value !== 'object' || value === null) {
    return value;
  }
  if ('$repeat' in value) {
    return value.$repeat.repeat(value.times);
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

const shown = (thread) => ({ id: thread.id, mine: thread.mine, status: thread.status });

test('a guest sees what they see on the wifi link', () => {
  const agentOnly = new Set(['guestId', 'askId', 'sentAt', 'deliveredAt', 'unansweredAt']);
  for (const { name, viewer, threads, expect } of visibilityCases) {
    const seen = forViewer(threads, viewer, false);
    const got = seen.map((thread) => ({ ...shown(thread), replies: thread.replies.map((reply) => shown(reply)) }));
    assert.deepEqual(got, expect, name);
    const comments = seen.flatMap((thread) => [thread, ...thread.replies]);
    for (const comment of comments) {
      const leaked = Object.keys(comment).filter((field) => agentOnly.has(field));
      assert.deepEqual(leaked, [], `${name}: ${comment.id} leaks agent details`);
    }
  }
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
      refused(() => mayAdd(threads, viewer, limits)),
      expect,
      name,
    );
  }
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
