import assert from 'node:assert/strict';
import { ReadableStream } from 'node:stream/web';
import { test } from 'node:test';
import {
  agentOnPhone,
  cleanAgent,
  cleanAnchor,
  cleanBody,
  cleanName,
  changeSince,
  countGuest,
  forViewer,
  HttpError,
  guestIdOf,
  merge,
  newCookie,
  shouldHearVersion,
  newId,
  cleanPeople,
  firstMessage,
  guestDeletion,
  OWNER_KEY,
  mayAdd,
  mayJoin,
  namedBlobs,
  PAGE_LIMITS,
  pageLimits,
  personKey,
  photoTarget,
  placeSent,
  RateLimiter,
  readJson,
  refusedCode,
  seenBy,
  stampOf,
  viewOf,
  visible,
  writeBuckets,
} from '../web/worker/rules.js';
import { expiryOf, filePart, pageMeta, phonePage, readForm, refuseForeign, routeOf } from '../web/worker/http.js';

const comment = (id, fields = {}) => ({
  id,
  pageId: 'p_1',
  parentId: null,
  author: 'guest',
  body: id,
  status: 'posted',
  guestId: 'ana',
  createdAt: `2026-12-03T10:00:0${id.at(-1)}.000Z`,
  ...fields,
});
const thread = (root, ...replies) => ({ ...root, replies });
const entry = (id, fields = {}) => ({ ...comment(id), guestName: 'Ana', anchor: null, deleted: false, ...fields });

test('guest text is trimmed and capped like on the wifi link', () => {
  assert.equal(cleanBody('  hi  '), 'hi');
  assert.throws(() => cleanBody(' '.repeat(3)), HttpError);
  assert.throws(
    () => cleanBody('x'.repeat(5001)),
    (error) => error.status === 413,
  );
  assert.equal(cleanName(' Ana‮\n  Lee '), 'Ana Lee');
  assert.equal(cleanName(''), 'Guest');
  assert.equal(cleanName('x'.repeat(50)).length, 40);
});

test('anchors keep only what the overlay reads', () => {
  assert.equal(cleanAnchor(null), null);
  assert.equal(cleanAnchor({}), null);
  assert.deepEqual(cleanAnchor({ quote: 'Use Postgres', x: 0.5, evil: '<script>' }), { quote: 'Use Postgres', x: 0.5 });
  assert.throws(() => cleanAnchor({ quote: 'x'.repeat(2001) }), HttpError);
  assert.throws(() => cleanAnchor({ x: 2 }), HttpError);
  assert.throws(() => cleanAnchor('text'), HttpError);
  assert.deepEqual(cleanAnchor({ selector: 'p', x: null, y: null }), { selector: 'p' }, 'null means not given');
});

const sending = (body) => new Request('https://fusen.example/s/t/api/comments', { method: 'POST', body });
const refusedWith = (status) => (error) => error instanceof HttpError && error.status === status;

test('what a guest sends must be a JSON object: anything else is refused, not a crash', async () => {
  assert.deepEqual(await readJson(sending('{"body":"hi"}')), { body: 'hi' });
  for (const bad of ['{"body":', 'null', '"text"', '']) {
    await assert.rejects(readJson(sending(bad)), refusedWith(400));
  }
  const huge = sending(' '.repeat(3 * 1024 * 1024));
  await assert.rejects(readJson(huge), refusedWith(413));
});

test('a body that never ends is refused once it passes the limit, not read to the end', async () => {
  const mebibyte = new Uint8Array(1024 * 1024).fill(32);
  const endless = new ReadableStream({ pull: (controller) => controller.enqueue(mebibyte) });
  const request = new Request('https://fusen.example/s/t/api/comments', {
    method: 'POST',
    body: endless,
    duplex: 'half',
  });
  await assert.rejects(readJson(request), refusedWith(413));
});

test('ids look like fusen’s own, so fusen can keep them', () => {
  assert.match(newId(), /^c_[\da-f]{8}$/);
});

test('the inbox shows over the threads fusen sent until fusen takes it', () => {
  const threads = [thread(comment('c_1', { author: 'user', status: 'delivered', guestId: undefined }))];
  const merged = merge(threads, [entry('c_2'), entry('c_3', { parentId: 'c_2' }), entry('c_4', { parentId: 'c_1' })]);
  assert.deepEqual(
    merged.map((root) => [root.id, root.replies.map((reply) => reply.id)]),
    [
      ['c_1', ['c_4']],
      ['c_2', ['c_3']],
    ],
  );
  assert.equal(threads[0].replies.length, 0, 'merge must not change what it was given');
});

test('a guest’s delete shows at once: the comment goes, or stays as a placeholder others depend on', () => {
  const sent = comment('c_1', { author: 'user', status: 'sent', sentAt: '2026-12-03T10:00:09.000Z' });
  const answered = comment('c_2', { guestId: 'ana' });
  const threads = [thread(sent), thread(answered, comment('c_3', { guestId: 'ben' }))];
  const merged = merge(threads, [entry('c_1', { body: 'changed' }), entry('c_2', { body: 'changed' })]);
  assert.deepEqual(
    merged.map((root) => root.body),
    ['c_1', 'c_2'],
    'a changed body never shows',
  );
  const deleted = merge(threads, [entry('c_1', { deleted: true }), entry('c_2', { deleted: true })]);
  assert.deepEqual(
    deleted.map((root) => [root.id, root.body, root.withdrawn ?? false, root.replies.length]),
    [['c_2', '', true, 1]],
    'even a message the agent has goes, unless others depend on it',
  );
  const notTheirs = merge(threads, [entry('c_2', { deleted: true, guestId: 'ben' })]);
  assert.equal(notTheirs[1].body, 'c_2', 'only whoever wrote it deletes it');
});

test('each guest sees which comments are theirs, and nobody’s id', () => {
  const [seen] = forViewer([thread(comment('c_1'), comment('c_2', { guestId: 'ben' }))], 'ana');
  assert.equal(seen.mine, true);
  assert.equal(seen.replies[0].mine, false);
  assert.equal('guestId' in seen || 'guestId' in seen.replies[0], false);
  const nobody = thread(comment('c_1', { guestId: '' }));
  assert.equal(forViewer([nobody], '')[0].mine, false, 'a guest without a cookie wrote nothing');
  const both = thread(comment('c_1'), comment('c_2', { guestId: 'ben' }), comment('c_3', { author: 'owner' }));
  assert.deepEqual(countGuest([both], 'ben'), { all: 2, own: 1 });
});

test('guests learn nothing about the agent; the owner’s phone keeps it all', () => {
  const asked = { author: 'user', guestId: '', status: 'delivered', sentAt: 'a', deliveredAt: 'b' };
  const answer = { author: 'agent', guestId: '', askId: 'c_1' };
  const threads = [thread(comment('c_1', asked), comment('c_2', answer))];
  const [shown] = forViewer(threads, 'ana', false);
  assert.deepEqual([shown.sentAt, shown.deliveredAt, shown.replies[0].askId], [undefined, undefined, undefined]);
  assert.equal(shown.status, 'posted', 'nor whether it reached the agent');
  const resolved = [thread(comment('c_1', { status: 'resolved' }))];
  assert.equal(forViewer(resolved, 'ana', false)[0].status, 'resolved');
  const [phone] = forViewer(threads, 'phone', true);
  assert.deepEqual([phone.status, phone.deliveredAt, phone.replies[0].askId], ['delivered', 'b', 'c_1']);
});

test('the phone shows the agent as fusen says it is, and offline while fusen is away', () => {
  const agent = cleanAgent({ state: 'working', label: 'Claude Code', extra: 1 });
  assert.deepEqual(agent, { state: 'working', label: 'Claude Code' });
  assert.deepEqual(cleanAgent({ state: 'offline' }), { state: 'offline' });
  assert.throws(() => cleanAgent({ state: 'asleep' }), HttpError);
  assert.throws(() => cleanAgent({ state: 'listening', label: 7 }), HttpError);
  assert.equal(cleanAgent({ state: 'listening', label: 'x'.repeat(99) }).label.length, 40);
  assert.deepEqual(agentOnPhone(true, agent), agent);
  assert.deepEqual(agentOnPhone(false, agent), { state: 'offline' }, 'nothing reaches an agent while fusen is away');
  assert.deepEqual(agentOnPhone(true), { state: 'offline' }, 'fusen has not said yet');
});

test('the owner’s limits count only as whole numbers above zero', () => {
  assert.deepEqual(pageLimits({ commentsPerMinute: 500, commentsPerPage: 0, tabsPerPage: '9', other: 3 }), {
    commentsPerMinute: 500,
  });
  assert.deepEqual(pageLimits(), {});
  assert.deepEqual(pageLimits({ commentsPerGuestPerMinute: 5, commentsPerGuest: -1, tabsPerGuest: 2.5 }), {
    commentsPerGuestPerMinute: 5,
  });
  assert.deepEqual(PAGE_LIMITS, {
    commentsPerMinute: 120,
    commentsPerPage: 2000,
    tabsPerPage: 1000,
    commentsPerGuestPerMinute: 20,
    commentsPerGuest: 200,
    tabsPerGuest: 10,
  });
});

test('each guest’s limits leave the owner’s phone alone', () => {
  const limits = { ...PAGE_LIMITS, commentsPerGuestPerMinute: 1, commentsPerGuest: 1, tabsPerGuest: 1 };
  assert.deepEqual(writeBuckets('p_1', null, limits), [{ key: 'page/p_1', perMinute: 120 }]);
  assert.deepEqual(writeBuckets('p_1', 'ana', limits), [
    { key: 'page/p_1', perMinute: 120 },
    { key: 'guest/p_1/ana', perMinute: 1 },
  ]);
  mayJoin([null, null, 'ana'], null, limits);
  assert.throws(() => mayJoin([null, 'ana'], 'ana', limits), { status: 429 });
  mayJoin([undefined, undefined], 'ana', limits);
  const phone = [thread(comment('c_1', { author: 'user', guestId: 'phone' })), thread(comment('c_2'))];
  mayAdd(phone, null, limits);
  assert.throws(() => mayAdd(phone, 'ana', limits), { status: 429 });
});

test('a refused socket closes with 4000 and the status it would have had', () => {
  assert.deepEqual(
    [404, 410, 429].map((status) => refusedCode(status)),
    [4404, 4410, 4429],
  );
});

const ids = (seen) => seen.map((root) => [root.id, root.replies.map((reply) => reply.id)]);

test('the owner’s delete takes a guest’s thread away at once, replies with it', () => {
  const threads = [thread(comment('c_1'), comment('c_2', { guestId: 'ben' })), thread(comment('c_3'), comment('c_4'))];
  const merged = merge(threads, [
    { id: 'x_1', kind: 'delete', target: 'c_4' },
    { id: 'x_2', kind: 'delete', target: 'c_1' },
  ]);
  assert.deepEqual(ids(merged), [['c_3', []]]);
  assert.deepEqual(ids(merge(threads, [{ id: 'x_1', kind: 'delete', target: 'c_9' }])).length, 2);
});

test('only cookies the Worker signed make a guest', async () => {
  const cookie = await newCookie('secret');
  const id = await guestIdOf('secret', cookie);
  assert.match(id, /^[\da-f]{16}$/);
  assert.equal(await guestIdOf('secret', cookie), id, 'the same cookie is the same guest');
  assert.equal(await guestIdOf('another secret', cookie), '');
  const unsigned = cookie.slice(0, cookie.indexOf('.'));
  assert.equal(await guestIdOf('secret', `${unsigned}.forged`), '');
  assert.equal(await guestIdOf('secret', ''), '');
});

test('the rate limiter counts per key per minute', () => {
  const limiter = new RateLimiter();
  const k = { key: 'k', perMinute: 2 };
  assert.deepEqual(
    [1, 2, 3].map(() => limiter.allow(1000, k)),
    [true, true, false],
  );
  assert.equal(limiter.allow(1000, { key: 'other', perMinute: 2 }), true);
  assert.equal(limiter.allow(61_000, k), true, 'a new minute starts again');
});

test('the rate limiter forgets buckets nobody used for a minute', () => {
  const limiter = new RateLimiter();
  for (const guest of ['ana', 'ben', 'cy']) {
    limiter.allow(0, ...writeBuckets('p_1', guest, PAGE_LIMITS));
  }
  assert.equal(limiter.size, 4, 'three guests and their page');
  limiter.allow(60_000, ...writeBuckets('p_2', 'dee', PAGE_LIMITS));
  assert.equal(limiter.size, 2, 'only the latest writer and their page');
});

test('a tab learns what changed since the stamp it last saw', () => {
  const stamp = stampOf(3, 7);
  assert.equal(stamp, '3.7');
  assert.equal(changeSince(null, 3, stamp), 'threads', 'a tab with no stamp has yet to load the page');
  assert.equal(changeSince('3.7', 3, stamp), '');
  assert.equal(changeSince('3.6', 3, stamp), 'threads');
  assert.equal(changeSince('2.9', 3, stamp), 'reload', 'a new version');
});

test('what the owner did on their phone shows until fusen does it', () => {
  const delivered = {
    status: 'delivered',
    sentAt: '2026-12-03T10:00:08.000Z',
    deliveredAt: '2026-12-03T10:00:09.000Z',
  };
  const resolved = merge([thread(comment('c_3', delivered))], [{ id: 'x_2', kind: 'resolve', target: 'c_3' }]);
  assert.equal(resolved[0].status, 'resolved');
  assert.equal(resolved.length, 1, 'an action is not a comment');
  const reopened = merge(
    [thread(comment('c_3', { ...delivered, status: 'resolved' })), thread(comment('c_4', { status: 'resolved' }))],
    [
      { id: 'x_3', kind: 'reopen', target: 'c_3' },
      { id: 'x_4', kind: 'reopen', target: 'c_4' },
    ],
  );
  assert.deepEqual(
    reopened.map((root) => root.status),
    ['delivered', 'posted'],
  );
});

test('making an answer public shows it with its question and its thread, and nothing else', () => {
  const root = comment('c_1', { author: 'user', private: true, sentAt: '2026-12-03T10:00:08.000Z' });
  const answer = comment('c_2', { author: 'agent', private: true, askId: 'c_1', parentId: 'c_1' });
  const ask = comment('c_3', { author: 'user', private: true, sentAt: '2026-12-03T10:00:08.000Z', parentId: 'c_1' });
  const later = comment('c_4', { author: 'agent', private: true, askId: 'c_3', parentId: 'c_1' });
  const [shown] = merge([thread(root, answer, ask, later)], [{ id: 'x_1', kind: 'public', target: 'c_4' }]);
  assert.deepEqual(
    [shown, ...shown.replies].map((seen) => [seen.id, Boolean(seen.private)]),
    [
      ['c_1', false],
      ['c_2', true],
      ['c_3', false],
      ['c_4', false],
    ],
  );
  assert.deepEqual(ids(forViewer([shown], 'ana', false)), [['c_1', ['c_3', 'c_4']]]);
});

test('only the owner sees private threads and private replies', () => {
  const threads = [
    thread(comment('c_1', { author: 'user', guestId: 'phone', private: true })),
    thread(comment('c_2'), comment('c_3', { author: 'user', guestId: 'phone', private: true })),
  ];
  assert.deepEqual(ids(forViewer(threads, 'ana', false)), [['c_2', []]]);
  assert.deepEqual(ids(forViewer(threads, 'phone', true)), [
    ['c_1', []],
    ['c_2', ['c_3']],
  ]);
  assert.equal(visible(threads, 'c_1', false), null, 'a guest can’t reply in a private thread');
  assert.equal(visible(threads, 'c_3', false), null);
  assert.equal(visible(threads, 'c_3', true).thread.id, 'c_2');
  assert.equal(newId('x').startsWith('x_'), true);
});

test('a guest’s delete is checked: they must see the comment and have written it', () => {
  const root = comment('c_1');
  const others = comment('c_2', { guestId: 'ben' });
  const hidden = comment('c_3', { author: 'user', guestId: 'phone', private: true });
  const threads = [thread(root, others, hidden), thread(comment('c_4', { author: 'user', private: true }))];
  assert.deepEqual(guestDeletion(threads, 'c_2', 'ben').plan, { remove: ['c_2'], withdraw: null, wholeThread: false });
  assert.throws(() => guestDeletion(threads, 'c_2', 'ana'), refusedWith(403));
  assert.throws(() => guestDeletion(threads, 'c_3', 'phone'), refusedWith(404), 'a private reply is not theirs to see');
  assert.throws(() => guestDeletion(threads, 'c_4', 'ana'), refusedWith(404));
  assert.throws(() => guestDeletion(threads, 'c_9', 'ana'), refusedWith(404));
  const withdrawn = [thread({ ...root, withdrawn: true, body: '' }, others)];
  assert.throws(() => guestDeletion(withdrawn, 'c_1', 'ana'), refusedWith(409), 'a placeholder is deleted already');
});

test('a guest’s first message with only a private reply under it looks like one that is gone', () => {
  const root = comment('c_1');
  const hiding = [thread(root, comment('c_2', { author: 'user', private: true }))];
  const alone = [thread(root)];
  const first = guestDeletion(hiding, 'c_1', 'ana').plan;
  const second = guestDeletion(alone, 'c_1', 'ana').plan;
  assert.deepEqual(
    [first.withdraw, second.withdraw],
    ['c_1', null],
    'the plans differ: the owner’s view, not the guest’s',
  );
  const afterHiding = merge(hiding, [entry('c_1', { deleted: true })]);
  const afterAlone = merge(alone, [entry('c_1', { deleted: true })]);
  assert.deepEqual(forViewer(afterHiding, 'ana', false), forViewer(afterAlone, 'ana', false));
  assert.deepEqual(forViewer(afterHiding, 'ana', false), []);
  assert.equal(visible(afterHiding, 'c_1', false), null, 'it can’t be found, deleted again or replied to');
  assert.equal(visible(afterHiding, 'c_1', true).comment.withdrawn, true, 'the owner still sees the placeholder');
});

test('a placeholder in the inbox keeps the reply to it attached', () => {
  const placeholder = entry('c_1', { body: '', withdrawn: true });
  const reply = entry('c_2', { parentId: 'c_1', guestId: 'ben' });
  const [root] = merge([], [placeholder, reply]);
  assert.deepEqual(
    [root.id, root.body, root.withdrawn, root.replies.map((each) => each.id)],
    ['c_1', '', true, ['c_2']],
  );
  const [shown] = forViewer([root], 'ben', false);
  assert.deepEqual([shown.withdrawn, shown.replies.length], [true, 1]);
});

test('a withdrawn first message left alone takes its thread with it', () => {
  const root = comment('c_1', { withdrawn: true, body: '' });
  const reply = comment('c_2', { guestId: 'ben' });
  const merged = merge([thread(root, reply)], [entry('c_2', { deleted: true, guestId: 'ben' })]);
  assert.deepEqual(ids(merged), []);
  assert.deepEqual(forViewer([thread(root)], 'ana', false), [], 'guests are shown nothing of it');
});

test('a delete for a message in a thread the owner already deleted changes nothing else', () => {
  const threads = [thread(comment('c_1'), comment('c_2', { guestId: 'ben' })), thread(comment('c_3'), comment('c_4'))];
  const merged = merge(threads, [
    { id: 'x_1', kind: 'delete', target: 'c_1' },
    entry('c_2', { deleted: true, guestId: 'ben' }),
    { id: 'x_2', kind: 'delete', target: 'c_2' },
    { id: 'x_3', kind: 'delete', target: 'c_1' },
    entry('c_4', { deleted: true }),
  ]);
  assert.deepEqual(ids(merged), [['c_3', []]]);
});

const guestRequest = (method, path = '/s/t/api/comments', headers = {}) =>
  new Request(`https://fusen.example${path}`, { method, headers });

const COMMENT_ID = /^\/api\/comments\/(c_[\da-f]{8})$/;
const nameOf = (method, path) => routeOf(guestRequest(method, path), path, COMMENT_ID, '/api/comments/:id').name;

test('a request is named by its method and route, a HEAD as the GET it is, a comment id as a placeholder', () => {
  assert.equal(nameOf('POST', '/api/comments'), 'POST /api/comments');
  assert.equal(nameOf('DELETE', '/api/comments/c_0123abcd'), 'DELETE /api/comments/:id');
  assert.equal(nameOf('HEAD', '/'), 'GET /', 'a HEAD is a GET without the body');
  assert.equal(nameOf('PUT', '/api/comments'), 'PUT /api/comments');
  assert.equal(nameOf('POST', '/nothing-here'), 'POST /nothing-here');
});

test('guest requests: the API is for the overlay alone, and writes carry x-fusen', () => {
  const url = new URL('https://fusen.example/s/t/api/comments');
  const header = { 'x-fusen': '1' };
  refuseForeign(guestRequest('POST', url.pathname, header), url, '/api/comments');
  refuseForeign(guestRequest('HEAD'), url, '/');
  assert.throws(() => refuseForeign(guestRequest('POST'), url, '/api/comments'), refusedWith(403));
  for (const foreign of [{ origin: 'https://evil.example' }, { 'sec-fetch-site': 'same-site' }]) {
    const request = guestRequest('GET', url.pathname, foreign);
    assert.throws(() => refuseForeign(request, url, '/api/comments'), refusedWith(403));
    refuseForeign(request, url, '/');
  }
});

test('what fusen sends that is malformed is a 400 with a reason, not a crash', async () => {
  const meta = {
    token: 't'.repeat(24),
    version: 1,
    threads: [],
    title: 'x',
    publishedAt: 'x',
    shellPolicy: 'x',
    contentPolicy: 'x',
    places: {},
    source: 's',
    fileCheck: '',
  };
  assert.equal(pageMeta(JSON.stringify(meta)).version, 1);
  const unfit = [{ version: 'one' }, { places: null }, { source: undefined }, { fileCheck: undefined }];
  for (const bad of [null, 'null', '[1]', '{', ...unfit.map((fields) => JSON.stringify({ ...meta, ...fields }))]) {
    assert.throws(() => pageMeta(bad), refusedWith(400));
  }
  assert.equal(expiryOf(null), null);
  assert.equal(expiryOf('2026-12-03T10:00:00Z'), Date.parse('2026-12-03T10:00:00Z'));
  for (const bad of ['tomorrow', 5, {}]) {
    assert.throws(() => expiryOf(bad), refusedWith(400));
  }
  await assert.rejects(readForm(sending('not a form')), refusedWith(400));
  const form = new FormData();
  form.set('shell', new Blob(['<p>']), 'shell.html');
  form.set('content', 'text, not a file');
  assert.deepEqual(await filePart(form, 'shell'), new TextEncoder().encode('<p>'));
  await assert.rejects(filePart(form, 'content'), refusedWith(400));
  await assert.rejects(filePart(form, 'missing'), refusedWith(400));
});

test('opening a phone link only shows a button: nothing is claimed, no cookie is given', async () => {
  const page = phonePage();
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('set-cookie'), null);
  assert.match(await page.text(), /<button[^>]*>Open as owner<\/button>/);
});

test('a person key matches what fusen computes, so the laptop and the Worker agree on who is who', async () => {
  assert.equal(await personKey('g_ana'), await personKey('g_ana'));
  assert.notEqual(await personKey('g_ana'), await personKey('g_ben'));
  assert.match(await personKey('g_ana'), /^[\da-f]{12}$/);
});

test('people fusen sends are cleaned: the owner has no name, and the list is capped', () => {
  const list = cleanPeople([
    { key: OWNER_KEY, name: 'sneaky', role: 'guest', where: 'laptop' },
    { key: 'a1', name: '  Ana  ', role: 'owner', where: 'wifi' },
  ]);
  assert.deepEqual(list, [
    { key: OWNER_KEY, role: 'owner', where: 'laptop' },
    { key: 'a1', name: 'Ana', role: 'guest', where: 'wifi' },
  ]);
  const crowd = Array.from({ length: PAGE_LIMITS.tabsPerPage + 5 }, (_, at) => ({ key: `k${at}`, where: 'wifi' }));
  assert.equal(cleanPeople(crowd).length, PAGE_LIMITS.tabsPerPage);
});

test('a malformed list of people from fusen is a 400, not a guess', () => {
  for (const bad of ['not a list', [{ key: 'b2', where: 'moon' }], [{ key: 3, where: 'wifi' }], ['nobody']]) {
    assert.throws(
      () => cleanPeople(bad),
      (error) => error instanceof HttpError && error.status === 400,
    );
  }
});

test('a viewer sees everyone else once, in the order they came, never themself', () => {
  const ana = { key: 'a', role: 'guest', where: 'cloudflare' };
  const owner = { key: OWNER_KEY, role: 'owner', where: 'laptop' };
  const phone = { key: OWNER_KEY, role: 'owner', where: 'phone' };
  assert.deepEqual(seenBy('a', [owner], [ana, phone]), [owner]);
  assert.deepEqual(seenBy(OWNER_KEY, [owner], [ana, phone]), [ana]);
  assert.deepEqual(seenBy('', [], [ana, ana]), [ana]);
});

test('a guest tab hears the Worker version in its first message', () => {
  const page = { version: 3, revision: 7 };
  assert.deepEqual(firstMessage('3.7', page, 'v1.2.0'), { event: '', stamp: '3.7', version: 'v1.2.0' });
  assert.deepEqual(firstMessage('3.6', page, 'v1.2.0'), { event: 'threads', stamp: '3.7', version: 'v1.2.0' });
  assert.equal(firstMessage('2.1', page, '').event, 'reload');
});

test('a tab hears which version runs once: not when it already knows, and never the laptop', () => {
  const seat = { pageId: 'p_1', person: {} };
  assert.equal(shouldHearVersion({ ...seat, version: 'v1' }, 'v2'), true, 'a seat from an older version');
  assert.equal(shouldHearVersion(seat, 'v2'), true, 'a seat from before versions were kept');
  assert.equal(shouldHearVersion({ ...seat, version: 'v2' }, 'v2'), false);
  assert.equal(shouldHearVersion(null, 'v2'), false);
});

const place = (reading) => ({ source: 's1', reading, memory: {} });

const photoFor = (target, id) => ({
  id: `x_${id}`,
  pageId: 'p_1',
  kind: 'photo',
  target,
  guestId: 'ana',
  photo: { id },
});

test('a photo that followed its comment shows on it, whether fusen has the comment yet or not', () => {
  const threads = [thread(comment('c_1')), thread(comment('c_2', { photo: { id: 'first' } }))];
  const inbox = [entry('c_3'), photoFor('c_1', 'a'), photoFor('c_2', 'b'), photoFor('c_3', 'c'), photoFor('c_9', 'd')];
  assert.deepEqual(
    merge(threads, inbox).map((root) => root.photo.id),
    ['a', 'first', 'c'],
  );
  assert.equal(threads[0].photo, undefined, 'merge must not change what it was given');
});

test('a photo never brings a comment back, and a withdrawn one takes none', () => {
  const kept = [thread(comment('c_1'))];
  const [said] = merge(kept, [entry('c_1', { photo: { id: 'a' } })]);
  assert.equal(said.photo, undefined, 'a comment said again changes nothing');
  const withdrawn = entry('c_2', { body: '', withdrawn: true });
  const merged = merge([], [withdrawn, entry('c_3', { parentId: 'c_2' }), photoFor('c_2', 'b'), photoFor('c_8', 'c')]);
  assert.deepEqual(
    merged.map((root) => [root.id, root.photo]),
    [['c_2', undefined]],
  );
});

test('a message that is withdrawn loses its photo', () => {
  const threads = [thread(comment('c_1', { photo: { id: 'a' } }), comment('c_2', { guestId: 'ben' }))];
  const [root] = merge(threads, [entry('c_1', { deleted: true })]);
  assert.equal(root.withdrawn, true);
  assert.equal(root.photo, undefined);
});

test('a viewer is told neither a thread started ahead of the copy nor its place', () => {
  const threads = [
    thread(comment('c_1', { aheadOf: 3 })),
    thread(comment('c_2', { author: 'user', guestId: 'phone', private: true, aheadOf: 2 })),
  ];
  const inbox = [entry('c_3', { place: place('waiting') }), entry('c_1', { place: place('older') })];
  const list = { threads: merge(threads, inbox), places: { c_1: place('one'), c_2: place('secret') }, inbox };
  const guest = viewOf(list, { viewer: 'ana', isOwner: false, version: 3, source: 's1' });
  assert.deepEqual(guest.places, { c_3: place('waiting') });
  assert.deepEqual(
    guest.threads.map((root) => root.id),
    ['c_3'],
  );
  const phone = viewOf(list, { viewer: 'phone', isOwner: true, version: 2, source: 's1' });
  assert.deepEqual(phone.places, { c_3: place('waiting') }, 'nor is the phone, which is on the link too');
  assert.deepEqual(
    phone.threads.map((root) => root.id),
    ['c_3'],
    'a thread ahead of a newer copy is ahead of this one too',
  );
  const published = viewOf(list, { viewer: 'ana', isOwner: false, version: 4, source: 's1' });
  assert.deepEqual(published.places, { c_1: place('one'), c_3: place('waiting') });
});

test('a viewer is told no place taken on another state than the copy shows', () => {
  const newer = { ...place('newer'), source: 's2' };
  const inbox = [entry('c_2', { place: place('from a tab still on the old copy') })];
  const list = { threads: merge([thread(comment('c_1'))], inbox), places: { c_1: place('one') }, inbox };
  assert.deepEqual(viewOf(list, { viewer: 'ana', isOwner: false, version: 2, source: 's2' }).places, {});
  const ahead = { ...list, places: { c_1: newer } };
  assert.deepEqual(viewOf(ahead, { viewer: 'ana', isOwner: false, version: 1, source: 's1' }).places, {
    c_2: inbox[0].place,
  });
});

test('the blobs named are the readings of the places and the photos of the messages', () => {
  const messages = [comment('c_1', { photo: { id: 'p1' } }), comment('c_2')];
  assert.deepEqual(namedBlobs(messages, [place('r1'), place('r2')]), { readings: ['r1', 'r2'], photos: ['p1'] });
});

test('only whoever opened a thread gives it its one photo', () => {
  const threads = [
    thread(comment('c_1'), comment('c_2')),
    thread(comment('c_3', { photo: { id: 'p' } })),
    thread(comment('c_4', { withdrawn: true })),
  ];
  assert.equal(photoTarget(threads, 'c_1', 'ana').id, 'c_1');
  assert.throws(() => photoTarget(threads, 'c_1', 'ben'), refusedWith(404));
  assert.throws(() => photoTarget(threads, 'c_2', 'ana'), refusedWith(404), 'a reply takes none');
  assert.throws(() => photoTarget(threads, 'c_9', 'ana'), refusedWith(404));
  assert.throws(() => photoTarget(threads, 'c_4', 'ana'), refusedWith(400));
  assert.throws(
    () => photoTarget(threads, 'c_3', 'ana'),
    (error) => error.status === 409 && error.code === 'taken',
  );
});

test('a place keeps the bytes of its reading, as they are hashed', () => {
  const sent = placeSent({ place: { source: 's1', memory: { from: 0 } }, reading: [['Total', false, true]] });
  assert.equal(new TextDecoder().decode(sent.reading), '[["Total",false,true]]');
});
