import assert from 'node:assert/strict';
import { test } from 'node:test';
import { StandIn } from '../demo/static/standin/server.js';
import { deletionOf } from '../web/overlay/state.js';

const API = '/demo';
const LONG_ENOUGH = 60_000;
const PART = { selector: '#p99' };
const EDIT = { part: 'p99', say: 'Added what normal is.' };
// What a tab takes of the thing under a click: where it points, the place, and the reading it lies in.
const TAKEN = {
  anchor: { ...PART, said: 'k3y' },
  source: 'report',
  memory: { from: 0, to: 1 },
  pieces: ['99th percentile'],
};

function setUp(t, threads = []) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const made = [];
  const news = [];
  const standIn = new StandIn({
    api: API,
    threads,
    visit: { person: { key: 'maya', name: 'Maya' }, thread: { id: 'hers', body: 'Why?', anchor: PART, replies: [] } },
    clicked: (anchor) => Promise.resolve(anchor.selector === PART.selector ? TAKEN : null),
    editAt: () => (made.includes(EDIT.part) ? null : EDIT),
    makeEdit({ part }) {
      made.push(part);
    },
    tell(event) {
      news.push(event);
    },
    goneWith: (thread, id) => deletionOf(thread, id, 'owner').remove,
  });
  const view = () => standIn.answer('GET', API);
  const post = async (body) => {
    const { comment } = await standIn.answer('POST', `${API}/comments`, body);
    return comment;
  };
  return { standIn, made, news, view, post };
}

// Lets everything that waits on a timer, or on what a timer started, happen.
async function letTimePass(t) {
  for (let turn = 0; turn < 10; turn += 1) {
    await new Promise((resolve) => {
      setImmediate(resolve);
    });
    t.mock.timers.tick(LONG_ENOUGH);
  }
}

test('a comment stays between people, and an ask gets an edit and an answer', async (t) => {
  const { made, view, post } = setUp(t);
  await post({ body: 'Nice', anchor: PART });
  const ask = await post({ body: 'What is normal?', anchor: PART, ask: true });
  await letTimePass(t);

  const { threads, agent } = await view();
  assert.deepEqual(made, ['p99']);
  assert.deepEqual(threads[0].replies, []);
  assert.equal(threads[1].status, 'delivered');
  assert.deepEqual(
    threads[1].replies.map(({ author, body, askId }) => ({ author, body, askId })),
    [{ author: 'agent', body: 'Added what normal is.', askId: ask.id }],
  );
  assert.equal(agent.state, 'listening');
});

test('asks are answered in the order they came, and the agent says when it has no edit left', async (t) => {
  const { view, post } = setUp(t);
  const first = await post({ body: 'What is normal?', anchor: PART, ask: true });
  await post({ body: 'And at night?', parentId: first.id, ask: true });
  await letTimePass(t);

  const { threads } = await view();
  const answers = threads[0].replies.filter((reply) => reply.author === 'agent');
  assert.equal(answers.length, 2);
  assert.equal(answers[0].askId, first.id);
  assert.match(answers[1].body, /none left here/);
});

test('an ask that is deleted before its turn changes nothing', async (t) => {
  const { standIn, made, view, post } = setUp(t);
  const ask = await post({ body: 'What is normal?', anchor: PART, ask: true });
  await standIn.answer('DELETE', `${API}/comments/${ask.id}`);
  await letTimePass(t);

  assert.deepEqual(made, []);
  const { threads } = await view();
  assert.deepEqual(threads, []);
});

test('a private answer is made public with its question', async (t) => {
  const { standIn, view, post } = setUp(t);
  await post({ body: 'What is normal?', anchor: PART, ask: true, private: true });
  await letTimePass(t);
  const before = await view();
  const [thread] = before.threads;
  assert.deepEqual([thread.private, thread.replies[0].private], [true, true]);

  await standIn.answer('POST', `${API}/comments/${thread.replies[0].id}/public`);
  const after = await view();
  const [shown] = after.threads;
  assert.deepEqual([shown.private, shown.replies[0].private], [false, false]);
});

test('a thread can be resolved and opened again', async (t) => {
  const { standIn, view, post } = setUp(t);
  const { id } = await post({ body: 'Nice', anchor: PART });
  await standIn.answer('POST', `${API}/comments/${id}/resolve`);
  const resolved = await view();
  assert.equal(resolved.threads[0].status, 'resolved');
  await standIn.answer('POST', `${API}/comments/${id}/reopen`);
  const reopened = await view();
  assert.equal(reopened.threads[0].status, 'posted');
});

test('someone who opens the link shows up and comments', async (t) => {
  const { standIn, news, view } = setUp(t);
  void standIn.letVisitorIn();
  await letTimePass(t);
  assert.deepEqual(news, ['comments', 'comments']);
  const { people, threads, places } = await view();
  assert.deepEqual(
    people.map((person) => person.name),
    ['Maya'],
  );
  assert.deepEqual(
    threads.map((thread) => thread.body),
    ['Why?'],
  );
  assert.equal(places.hers.source, TAKEN.source);
});

test('a teammate’s comment has what their tab took at the click, and a reading the page can get', async (t) => {
  const gone = { id: 'gone', body: 'On what is not there', anchor: { selector: '#nothing' }, replies: [] };
  const { standIn, view } = setUp(t, [{ id: 'theirs', body: 'Fine?', anchor: PART, replies: [] }, gone]);
  const { threads, places } = await view();
  assert.deepEqual(
    threads.map(({ anchor }) => anchor),
    [TAKEN.anchor, gone.anchor],
  );
  assert.deepEqual(Object.keys(places), ['theirs']);
  assert.deepEqual(places.theirs.memory, TAKEN.memory);
  assert.deepEqual(await standIn.answer('GET', `${API}/readings/${places.theirs.reading}`), TAKEN.pieces);
});

test('your comment keeps its place, then the one the page takes after an edit, and where it stood', async (t) => {
  const { standIn, view, post } = setUp(t);
  const place = { source: 'report', memory: { from: 2, to: 3 } };
  const { id } = await post({ body: 'Nice', anchor: PART, place, reading: ['before'] });
  const first = await view();
  assert.deepEqual(first.places[id].memory, place.memory);

  const again = { source: 'report+p99', reading: ['after'], memories: { [id]: { from: 4, to: 5 } } };
  await standIn.answer('PUT', `${API}/places`, again);
  const second = await view();
  assert.equal(second.places[id].source, again.source);
  assert.deepEqual(await standIn.answer('GET', `${API}/readings/${second.places[id].reading}`), ['after']);

  const stood = { source: 'report+p99+mins', reading: ['gone'], memories: { [id]: { stood: 4 } }, isStood: true };
  await standIn.answer('PUT', `${API}/places`, stood);
  const third = await view();
  assert.equal(third.places[id].source, again.source);
  assert.equal(third.places[id].stood.source, stood.source);

  await standIn.answer('DELETE', `${API}/comments/${id}`);
  const last = await view();
  assert.deepEqual(last.places, {});
});

test('no state of the file is kept, so a place always comes with its reading', async (t) => {
  const { standIn } = setUp(t);
  await assert.rejects(standIn.file(`${API}/sources/report`), { status: 404 });
  await assert.rejects(standIn.file(`${API}/download`), { status: 409 });
});

test('what only fusen itself can do is refused with a reason', async (t) => {
  const { standIn } = setUp(t);
  await assert.rejects(standIn.answer('POST', `${API}/publish/preview`), { status: 409, message: /on your computer/ });
});

test('a photo of what a comment is on is taken without a complaint', async (t) => {
  const { standIn, view, post } = setUp(t);
  const { id } = await post({ body: 'Nice', anchor: PART });
  await standIn.answer('PUT', `${API}/comments/${id}/photo`, { image: 'aGk=' });

  const { threads } = await view();
  assert.equal(threads[0].photo, undefined);
});
