import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SCENES, stillOf } from '../site/static/demo/scenes.js';
import { BLANK, forOverlay, openPin, pinsOf } from '../site/static/demo/state.js';
import { agentOnThread, laneGroups, threadState, typingSpot } from '../web/overlay/state.js';

const sceneNamed = (key) => SCENES.find((scene) => scene.key === key);
const pages = (key) => sceneNamed(key).frames.map((frame) => frame.page);
const lastPage = (key) => sceneNamed(key).frames.at(-1).page;
const onThread = (page) => agentOnThread(forOverlay(page.threads[0]), page.agent);
const QUESTION = { id: 'c1', anchor: { part: 'cause', x: 0.5, y: 0.5, quote: 'q' }, author: 'user', body: 'Why?' };

test('the chapters are the story, in order', () => {
  assert.deepEqual(
    SCENES.map((scene) => scene.key),
    ['written', 'point', 'ask', 'fixed', 'share', 'phone'],
  );
});

test('every scene starts at once, runs forward, and always has a line from the agent', () => {
  for (const scene of SCENES) {
    const times = scene.frames.map((frame) => frame.at);
    assert.equal(times[0], 0, scene.key);
    assert.deepEqual(
      times,
      times.toSorted((a, b) => a - b),
      scene.key,
    );
    for (const frame of scene.frames) {
      assert.ok(frame.say, `${scene.key} at ${frame.at}`);
      assert.deepEqual(Object.keys(frame.page), Object.keys(BLANK), `${scene.key} at ${frame.at}`);
    }
  }
});

test('pointing: the Comment tool turns on, then a box opens and the comment is typed in', () => {
  const [before, toolOn, boxOpen, ...typing] = pages('point');
  assert.equal(before.mode, 'browse');
  assert.equal(toolOn.mode, 'comment');
  assert.equal(toolOn.composer, null);
  assert.deepEqual(openPin(boxOpen), { thread: null, anchor: boxOpen.composer.anchor, number: 1, isOpen: true });
  assert.equal(boxOpen.typing, '');
  const typed = typing.map((page) => page.typing);
  assert.ok(typed.every((text, index) => text.length === index + 1));
  assert.equal(typed.at(-1), 'Which release fixes this?');
});

test('asking: the menu opens, Ask agent is picked, and the question goes to the agent, which takes it', () => {
  const [written, menu, picked, sent, taken, opened] = pages('ask');
  assert.equal(written.typing, lastPage('point').typing, 'it starts where pointing stopped');
  assert.deepEqual(menu.pick, { mode: 'reply', isMenuOpen: true });
  assert.deepEqual(picked.pick, { mode: 'askall', isMenuOpen: false });
  assert.equal(sent.composer, null);
  assert.equal(onThread(sent), 'queued', 'the pin turns red at once');
  assert.equal(taken.agent, 'working');
  assert.equal(onThread(taken), 'working');
  assert.equal(
    threadState(forOverlay(opened.threads[0]), { agentState: 'working', viewer: 'owner' }).text,
    'Agent is on it',
  );
  assert.equal(openPin(opened).number, 1);
});

test('the fix: the agent answers, the part is edited and outlined, and a toast says so', () => {
  const [arrived, read] = pages('fixed');
  assert.equal(arrived.agent, 'listening');
  assert.equal(onThread(arrived), null, 'answered');
  assert.equal(forOverlay(arrived.threads[0]).replies[0].author, 'agent');
  assert.deepEqual(arrived.edited, ['cause']);
  assert.deepEqual(arrived.changed, ['cause']);
  assert.equal(arrived.toast.text, 'Agent answered on 1');
  assert.equal(openPin(read).number, 1);
});

test('the follow-up: asked privately in the same thread, the agent writes and answers inside the lane', () => {
  const fixedPages = pages('fixed');
  const read = fixedPages[1];
  const after = fixedPages.slice(2);
  assert.ok(
    after.every((page) => page.openId === 'c1'),
    'the thread stays open',
  );
  assert.ok(
    after.every((page) => page.deskFocus === 'cause' && page.changed.length === 0),
    'the change was seen, and the page scrolls up to make room for the talk',
  );
  assert.ok(
    pages('share').every((page) => page.deskFocus === null),
    'the next scene starts from the top',
  );
  assert.ok(
    after.some((page) => page.pick.isMenuOpen),
    'the menu opens',
  );
  const sent = after.find((page) => page.threads[0].replies.length === 2);
  assert.equal(sent.pick.mode, 'askme');
  assert.equal(sent.typing, '', 'the box empties once it is sent');
  const taken = after.find((page) => page.agent === 'working');
  assert.equal(typingSpot(forOverlay(taken.threads[0]), { agentState: 'working', viewer: 'owner' }).isInLane, true);
  const last = lastPage('fixed');
  assert.equal(last.agent, 'listening');
  assert.equal(onThread(last), null, 'answered');
  assert.deepEqual(
    laneGroups(forOverlay(last.threads[0])).map((group) =>
      group.kind === 'lane' ? group.comments.map((comment) => comment.author) : group.comment.author,
    ),
    ['user', 'agent', ['user', 'agent']],
    'the public answer, then the private ask and its answer in one lane',
  );
  assert.deepEqual(last.threads[0].replies.slice(0, 1), read.threads[0].replies, 'the public answer stays as it was');
});

test('sharing: the Share panel, then three collaborators each point, write and post a comment', () => {
  const [panel, ...after] = pages('share');
  assert.equal(sceneNamed('share').device, 'desk');
  assert.equal(panel.isSharing, true);
  assert.deepEqual(panel.cursors, []);
  assert.ok(after.every((page) => !page.isSharing));
  const writers = after.map((page) => page.cursors.filter((cursor) => cursor.says !== '').length);
  assert.ok(writers.includes(1) && writers.every((count) => count <= 1));
  const last = lastPage('share');
  assert.deepEqual(
    last.cursors.map((cursor) => cursor.name),
    ['Maya', 'Ravi', 'Jo'],
  );
  const guests = last.threads.filter((thread) => thread.author === 'guest');
  assert.deepEqual(
    guests.map((thread) => thread.name),
    ['Maya', 'Ravi', 'Jo'],
  );
  assert.ok(
    guests.every((thread) => !thread.ask),
    'people comment; only the owner asks the agent',
  );
  assert.equal(last.toast.text, 'Jo commented');
  assert.equal(last.agent, 'listening');
});

test('on the phone: a reply is typed and asked privately, the agent takes it, the sheet folds and closes', () => {
  const scene = sceneNamed('phone');
  assert.equal(scene.device, 'phone');
  const phonePages = pages('phone');
  assert.ok(
    phonePages.some((page) => page.pick.isMenuOpen),
    'the menu opens',
  );
  assert.deepEqual(phonePages[0].threads, lastPage('fixed').threads, 'it starts where the follow-up stopped');
  const sent = phonePages.find((page) => page.threads[0].replies.length === 4);
  assert.equal(sent.pick.mode, 'askme');
  assert.equal(sent.typing, '', 'the box empties once it is sent');
  const ask = sent.threads[0].replies.at(-1);
  assert.deepEqual([ask.body, ask.private, ask.ask], ['Looks right. Ship it.', true, 'queued']);
  const groups = laneGroups(forOverlay(sent.threads[0]));
  assert.deepEqual(
    groups.map((group) => (group.kind === 'lane' ? group.comments.length : group.kind)),
    ['message', 'message', 3],
    'the new private ask joins the lane, in order',
  );
  const folded = phonePages.findIndex((page) => page.isSheetFolded);
  assert.ok(folded > 0 && phonePages[folded].openId === 'c1', 'the thread folds while it is open');
  assert.ok(phonePages.slice(0, folded).every((page) => !page.isSheetFolded));
  const last = lastPage('phone');
  assert.equal(last.openId, null);
  assert.equal(onThread(last), 'working');
  assert.equal(typingSpot(forOverlay(last.threads[0]), { agentState: 'working', viewer: 'phone' }).isInLane, true);
});

test('with motion turned down a scene is its last frame, at once', () => {
  const point = sceneNamed('point');
  const still = stillOf(point);
  assert.equal(still.frames.length, 1);
  assert.deepEqual(still.frames[0], { ...point.frames.at(-1), at: 0 });
  assert.equal(still.device, point.device);
});

test('a new comment gets the pin after the threads, and it is the open one', () => {
  const state = {
    ...BLANK,
    threads: [{ ...QUESTION, replies: [] }],
    composer: { anchor: { part: 'title', x: 1, y: 0 } },
  };
  assert.deepEqual(
    pinsOf(state).map((pin) => [pin.number, pin.isOpen]),
    [
      [1, false],
      [2, true],
    ],
  );
  assert.equal(openPin({ ...BLANK, threads: state.threads }), null);
});

test('a demo thread reads like a real one: asks are queued, then taken, then answered', () => {
  const ask = (state) => forOverlay({ ...QUESTION, ask: state, replies: [] });
  assert.equal(agentOnThread(ask('queued'), 'listening'), 'queued');
  assert.equal(agentOnThread(ask('taken'), 'working'), 'working');
  const answered = forOverlay({ ...QUESTION, ask: 'taken', replies: [{ author: 'agent', body: 'Done.' }] });
  assert.equal(agentOnThread(answered, 'working'), null);
  assert.ok(answered.replies[0].createdAt >= answered.createdAt, 'replies come after the question');
  assert.equal(forOverlay({ ...QUESTION, replies: [] }).status, 'posted', 'a plain comment is not an ask');
});
