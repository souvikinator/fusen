import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newPositions } from '../web/overlay/diff.js';
import {
  barBox,
  bubbleTop,
  cardBox,
  cardRoom,
  centredCard,
  dockSide,
  dockStart,
  fanOut,
  fitCard,
  keepClear,
  MIN_CARD,
  placePop,
  resizedCard,
  roomAt,
  roomForBar,
  roomUnder,
  spotOf,
  unionOf,
} from '../web/overlay/geometry.js';
import { BUBBLE_HEIGHT } from '../web/overlay/styles.js';
import { firstLine } from '../web/overlay/markdown.js';
import deletionCases from './rules/deletions.json' with { type: 'json' };
import {
  anchorToShow,
  agentOnThread,
  agentStatus,
  authorLabel,
  barTools,
  bodyOf,
  composerModes,
  deletionOf,
  hereText,
  heardVersion,
  joinedText,
  newcomers,
  personName,
  placeOf,
  initialUi,
  isSiteOnBar,
  isUnanswered,
  isUnread,
  laneGroups,
  listOf,
  markedBy,
  menuRows,
  newsOf,
  newsText,
  numberThreads,
  pinTone,
  removalNote,
  seenAll,
  spotChange,
  spotNote,
  threadState,
  updateNews,
  updateOutcome,
  typingSpot,
  lastRow,
  uiReducer,
} from '../web/overlay/state.js';

const press = (state, key) => uiReducer(state, { type: 'key', key });
const composer = { anchor: null, x: 1, y: 2 };

test('C toggles the Comment tool and clears open popovers when it turns on', () => {
  const open = { ...initialUi, openId: 'c_1', composer, bubble: { anchor: null } };
  const on = press(open, 'c');
  assert.deepEqual([on.mode, on.openId, on.composer, on.bubble], ['comment', null, null, null]);
  assert.equal(press(on, 'C').mode, 'browse');
  assert.equal(press({ ...initialUi, mode: 'comment' }, 'v').mode, 'browse');
});

test('the Comment tool closes an open panel when it turns on, by key or by button', () => {
  const listed = { ...initialUi, panel: 'list' };
  assert.deepEqual([press(listed, 'c').mode, press(listed, 'c').panel], ['comment', null]);
  const clicked = uiReducer(listed, { type: 'mode', mode: 'comment' });
  assert.deepEqual([clicked.mode, clicked.panel], ['comment', null]);
  const reopened = uiReducer(clicked, { type: 'togglePanel', panel: 'list' });
  assert.deepEqual(
    [reopened.mode, reopened.panel],
    ['comment', 'list'],
    'the list can still be opened while commenting',
  );
  assert.equal(uiReducer(reopened, { type: 'mode', mode: 'browse' }).panel, 'list', 'leaving the tool keeps the list');
});

test('Escape closes a panel first, then a popover, and only then leaves the Comment tool', () => {
  const state = { ...initialUi, mode: 'comment', composer, panel: 'list' };
  const first = press(state, 'Escape');
  assert.deepEqual([first.panel, first.composer, first.mode], [null, composer, 'comment']);
  const second = press(first, 'Escape');
  assert.deepEqual([second.composer, second.mode], [null, 'comment']);
  assert.equal(press(second, 'Escape').mode, 'browse');
});

test('a panel toggles, and opening one closes the thread and composer', () => {
  const open = uiReducer({ ...initialUi, openId: 'c_1', composer }, { type: 'togglePanel', panel: 'share' });
  assert.deepEqual([open.panel, open.openId, open.composer], ['share', null, null]);
  assert.equal(uiReducer(open, { type: 'togglePanel', panel: 'menu' }).panel, 'menu');
  assert.equal(uiReducer(open, { type: 'togglePanel', panel: 'share' }).panel, null);
  assert.equal(uiReducer(open, { type: 'openPanel', panel: 'pages' }).panel, 'pages');
  assert.equal(uiReducer(open, { type: 'closePanel' }).panel, null);
});

test('clicking in the page closes panels and popovers but keeps the tool', () => {
  const state = { ...initialUi, mode: 'comment', panel: 'list', openId: 'c_1' };
  const after = uiReducer(state, { type: 'pageClick' });
  assert.deepEqual([after.panel, after.openId, after.mode], [null, null, 'comment']);
});

test('going to a comment from the list opens it, flashes its pin, and closes the list', () => {
  const state = { ...initialUi, mode: 'comment', panel: 'list', composer };
  const gone = uiReducer(state, { type: 'goto', id: 'c_2' });
  assert.deepEqual(
    [gone.openId, gone.flashId, gone.panel, gone.composer, gone.mode],
    ['c_2', 'c_2', null, null, 'browse'],
  );
  assert.equal(uiReducer(gone, { type: 'flashed' }).flashId, null);
});

test('clicking a pin toggles its popover and closes the composer and panel', () => {
  const state = { ...initialUi, composer, panel: 'list' };
  const opened = uiReducer(state, { type: 'togglePopover', id: 'c_1' });
  assert.deepEqual([opened.openId, opened.composer, opened.panel], ['c_1', null, null]);
  assert.equal(uiReducer(opened, { type: 'togglePopover', id: 'c_1' }).openId, null);
  assert.equal(uiReducer(opened, { type: 'togglePopover', id: 'c_2' }).openId, 'c_2');
});

const commenting = { ...initialUi, mode: 'comment' };
const sent = (state) => ({ type: 'posted', composer: state.composer });

test('posting closes the composer and leaves the Comment tool, also after the composer moved', () => {
  const writing = uiReducer(commenting, { type: 'pin', composer });
  const moved = uiReducer(writing, { type: 'pin', composer: { ...composer, x: 30 } });
  for (const state of [writing, moved]) {
    const posted = uiReducer(state, sent(writing));
    assert.deepEqual([posted.composer, posted.mode], [null, 'browse']);
  }
});

test('a comment that is posted leaves alone the next one, started while it was on its way', () => {
  const writing = uiReducer(commenting, { type: 'pin', composer });
  const closed = uiReducer(writing, { type: 'closePopovers' });
  const next = uiReducer(closed, { type: 'pin', composer });
  assert.equal(uiReducer(next, sent(writing)), next);
  assert.equal(uiReducer(closed, sent(writing)).mode, 'browse', 'it puts the tool away that it was made with');
});

test('a comment on selected text that is posted leaves the Comment tool as it is', () => {
  const writing = uiReducer(initialUi, { type: 'comment', composer });
  const again = uiReducer(writing, { type: 'mode', mode: 'comment' });
  assert.deepEqual([writing.mode, uiReducer(again, sent(writing)).mode], ['browse', 'comment']);
});

test('the selection bubble hands over to the composer', () => {
  const state = uiReducer(initialUi, { type: 'selection', bubble: { anchor: 'a' } });
  const next = uiReducer(state, { type: 'comment', composer });
  assert.equal(next.bubble, null);
  assert.deepEqual(next.composer, { ...composer, began: 1, isByTool: false });
});

test('opening a thread, a panel or the Comment tool takes the selection bubble away', () => {
  const selected = { ...initialUi, hasPages: true, bubble: { anchor: 'a' } };
  const openings = [
    { type: 'togglePopover', id: 'c_1' },
    { type: 'goto', id: 'c_1' },
    { type: 'togglePanel', panel: 'list' },
    { type: 'openPanel', panel: 'share' },
    { type: 'key', key: 'p' },
    { type: 'key', key: 'c' },
  ];
  for (const action of openings) {
    assert.equal(uiReducer(selected, action).bubble, null, JSON.stringify(action));
  }
});

test('a page posting "pin" gets a comment box only while the Comment tool is on', () => {
  const pin = { type: 'pin', composer };
  assert.equal(uiReducer(initialUi, pin).composer, null);
  assert.deepEqual(uiReducer(commenting, pin).composer, { ...composer, began: 1, isByTool: true });
});

test('a second "pin" moves the comment box that is open to the new spot, and the Comment tool stays on', () => {
  const placing = uiReducer({ ...initialUi, mode: 'comment' }, { type: 'pin', composer });
  const elsewhere = { anchor: { quote: 'somewhere else' }, x: 1, y: 2 };
  const moved = uiReducer(placing, { type: 'pin', composer: elsewhere });
  assert.deepEqual([moved.composer, moved.mode], [{ ...elsewhere, began: 1, isByTool: true }, 'comment']);
});

test('a comment being written goes where the page says its spot is, and stays when the page says nothing of it', () => {
  const writing = { ...initialUi, composer: { anchor: { quote: 'cost' }, x: 10, y: 20 }, drafts: 2 };
  const placed = (points) => uiReducer(writing, { type: 'draftPlaced', points }).composer;
  assert.deepEqual(placed({ draft_2: { x: 10, y: 170 } }), { ...writing.composer, y: 170 });
  assert.equal(placed({ draft_2: { x: 10, y: 170 } }).anchor, writing.composer.anchor);
  assert.equal(placed({ draft_2: null }), writing.composer);
  assert.equal(placed({ draft_1: { x: 1, y: 2 }, c_1: { x: 3, y: 4 } }), writing.composer);
  for (const id of ['draft_0', 'draft_2', 'null']) {
    assert.equal(uiReducer(initialUi, { type: 'draftPlaced', points: { [id]: { x: 1, y: 2 } } }), initialUi, id);
  }
});

test('folding the toolbar closes what it opened, and unfolding brings it back', () => {
  const folded = uiReducer({ ...initialUi, panel: 'menu', openId: 'c_1' }, { type: 'toggleToolbar' });
  assert.deepEqual([folded.isFolded, folded.panel, folded.openId], [true, null, null]);
  assert.equal(uiReducer(folded, { type: 'toggleToolbar' }).isFolded, false);
});

test('on a phone, each thread starts unfolded', () => {
  let state = uiReducer(initialUi, { type: 'togglePopover', id: 'a' });
  state = uiReducer(state, { type: 'toggleSheet' });
  assert.equal(state.isSheetFolded, true);
  assert.equal(press(state, 'Escape').openId, null);
  assert.equal(uiReducer(state, { type: 'togglePopover', id: 'b' }).isSheetFolded, false);
  assert.equal(uiReducer(state, { type: 'closePopovers' }).isSheetFolded, false);
});

test('an unknown action is an error, not a silent no-op', () => {
  assert.throws(() => uiReducer(initialUi, { type: 'nope' }), /unknown action: nope/);
});

test('P opens and closes the Pages list, only for a viewer who has one', () => {
  const owner = { ...initialUi, hasPages: true, openId: 'c_1' };
  const listed = press(owner, 'p');
  assert.deepEqual([listed.panel, listed.openId], ['pages', null]);
  assert.equal(press(listed, 'p').panel, null);
  assert.equal(press(listed, 'escape').panel, null);
  assert.equal(press(initialUi, 'p'), initialUi);
});

test('changes: only blocks that are new count, duplicates included', () => {
  assert.deepEqual(newPositions(['P:a', 'P:b'], ['P:a', 'P:b']), []);
  assert.deepEqual(newPositions(['P:a', 'P:b'], ['P:a', 'P:c', 'P:b']), [1]);
  assert.deepEqual(newPositions(['P:a'], ['P:a', 'P:a']), [1]);
  assert.deepEqual(newPositions([], ['H1:x']), [0]);
});

const grid = (cells) => [...cells].map((cell) => `TD:${cell}`);
const votes = (...answers) => answers.flatMap((answer, team) => [`TD:Team ${team}`, `TD:${answer}`]);

test('changes: an edit is marked where it was made, also to what reads like other parts', () => {
  assert.deepEqual(newPositions(votes('No', 'Yes', 'No', 'Yes'), votes('Yes', 'Yes', 'No', 'Yes')), [1]);
  assert.deepEqual(newPositions(votes('No', 'Yes', 'No', 'Yes'), votes('Yes', 'No', 'No', 'Yes')), [1, 3]);
});

test('changes: a part that only moved is not new, and neither is what moved with it', () => {
  assert.deepEqual(newPositions(['P:intro', 'P:a', 'P:b'], ['P:a', 'P:b', 'P:intro']), []);
  const sorted = ['TD:Team 2', 'TD:Yes', 'TD:Team 1', 'TD:Yes', 'TD:Team 0', 'TD:No'];
  assert.deepEqual(newPositions(votes('No', 'Yes', 'Yes'), sorted), []);
});

test('changes: where no part is the only one of its kind, each is compared with the one in its place', () => {
  assert.deepEqual(newPositions(grid('YNYNYNY'), grid('YYYNYYY')), [1, 5]);
  assert.deepEqual(newPositions(grid('aYNYb'), grid('aNYYNb')), [4], 'one part more: one is new');
  assert.deepEqual(newPositions(grid('aYNYb'), grid('aYNb')), [], 'one part less: none is new');
});

const at = (minute) => `2026-12-08T10:${String(minute).padStart(2, '0')}:00Z`;
const say = (id, minute, fields = {}) => ({ id, author: 'user', body: id, createdAt: at(minute), ...fields });
const ask = (id, minute, fields = {}) => say(id, minute, { sentAt: at(minute), status: 'delivered', ...fields });
const answer = (id, minute, fields = {}) => say(id, minute, { author: 'agent', ...fields });
const thread = (first, replies = [], status = first.status ?? 'open') => ({ ...first, status, replies });

const ASKED = thread(ask('c_1', 1));
const ANSWERED = thread(ask('c_1', 1), [answer('r_1', 2)]);
const ASKED_AGAIN = thread(ask('c_1', 1), [answer('r_1', 2), ask('r_2', 3)]);
const QUEUED = thread(ask('c_1', 1, { status: 'sent' }));
const NO_ANSWER = thread(ask('c_1', 1, { unansweredAt: at(2) }));
const PLAIN = thread(say('c_1', 1));
const RESOLVED = thread(say('c_1', 1), [], 'resolved');
const RESOLVED_ASK = thread(ask('c_1', 1), [], 'resolved');
const PRIVATE_ASK = thread(ask('c_1', 1, { private: true }));
const ASKED_IN_REPLY = thread(say('c_1', 1), [ask('r_1', 2)]);
const GUEST_NOTE = thread(say('c_9', 1, { author: 'guest' }));
const ownerSees = (agentState) => ({ agentState, viewer: 'owner' });
const GUEST_WHILE_WORKING = { agentState: 'working', viewer: 'guest' };

test('the agent is on a thread only while its last ask is unanswered and it is working', () => {
  assert.equal(agentOnThread(ASKED, 'working'), 'working');
  assert.equal(agentOnThread(ASKED, 'listening'), null);
  assert.equal(agentOnThread(ANSWERED, 'working'), null);
  assert.equal(agentOnThread(ASKED_AGAIN, 'working'), 'working');
  assert.equal(agentOnThread(QUEUED, 'working'), 'queued');
  assert.equal(agentOnThread(PLAIN, 'working'), null, 'a plain comment never goes to the agent');
  assert.equal(agentOnThread(RESOLVED_ASK, 'working'), null);
});

test('thread labels say what happens next, and guests never see agent states', () => {
  assert.deepEqual(threadState(ASKED, ownerSees('working')), { tone: 'red', text: 'Agent is on it' });
  assert.equal(threadState(QUEUED, ownerSees('working')).text, 'Goes to the agent next');
  assert.equal(threadState(QUEUED, ownerSees('listening')).text, 'Going to the agent');
  assert.equal(threadState(QUEUED, ownerSees('offline')).text, 'Waits for the agent');
  assert.equal(threadState(QUEUED, GUEST_WHILE_WORKING), null);
  assert.deepEqual(threadState(RESOLVED, ownerSees('working')), { tone: 'muted', text: 'Resolved' });
  assert.equal(pinTone(QUEUED, ownerSees('working')), 'queued');
  assert.equal(pinTone(QUEUED, GUEST_WHILE_WORKING), '');
});

test('an ask the agent stopped on says No answer, whatever the agent does now, and ask again queues it', () => {
  for (const state of ['working', 'listening', 'offline']) {
    assert.equal(agentOnThread(NO_ANSWER, state), 'noanswer', state);
    assert.deepEqual(threadState(NO_ANSWER, ownerSees(state)), { tone: 'muted', text: 'No answer' });
    assert.equal(pinTone(NO_ANSWER, ownerSees(state)), 'noanswer');
    assert.equal(isUnanswered(NO_ANSWER, ownerSees(state)), true);
  }
  const askedAgain = thread(ask('c_1', 1, { status: 'sent', unansweredAt: undefined }));
  assert.equal(agentOnThread(askedAgain, 'working'), 'queued');
  assert.equal(isUnanswered(askedAgain, ownerSees('working')), false);
  const answeredLater = thread(ask('c_1', 1), [answer('r_1', 3, { askId: 'c_1' })]);
  assert.equal(agentOnThread(answeredLater, 'working'), null);
  const askedNext = thread(ask('c_1', 1, { unansweredAt: at(2) }), [ask('r_1', 3)]);
  assert.equal(agentOnThread(askedNext, 'working'), 'working', 'only the last ask decides');
  assert.equal(agentOnThread({ ...NO_ANSWER, status: 'resolved' }, 'working'), null);
});

test('guests never see that an ask went unanswered', () => {
  assert.equal(threadState(NO_ANSWER, { agentState: 'working', viewer: 'guest' }), null);
  assert.equal(pinTone(NO_ANSWER, { agentState: 'working', viewer: 'guest' }), '');
  assert.equal(isUnanswered(NO_ANSWER, { agentState: 'working', viewer: 'guest' }), false);
});

test('private messages stay where they were said, grouped into lanes only when they are next to each other', () => {
  const messages = thread(say('c_1', 1), [
    ask('r_1', 2, { private: true }),
    answer('r_2', 3, { private: true }),
    say('r_3', 4, { author: 'guest' }),
    ask('r_4', 5, { private: true }),
    say('r_5', 6),
  ]);
  const shape = laneGroups(messages).map((group) =>
    group.kind === 'lane' ? group.comments.map((comment) => comment.id) : group.comment.id,
  );
  assert.deepEqual(shape, ['c_1', ['r_1', 'r_2'], 'r_3', ['r_4'], 'r_5']);
});

test('the typing row goes into the lane when the agent works on a private ask', () => {
  assert.deepEqual(typingSpot(PRIVATE_ASK, ownerSees('working')), { isInLane: true, askId: 'c_1' });
  assert.deepEqual(typingSpot(ASKED_IN_REPLY, ownerSees('working')), { isInLane: false, askId: 'r_1' });
  assert.equal(typingSpot(ASKED, ownerSees('listening')), null);
  assert.equal(typingSpot(ASKED, GUEST_WHILE_WORKING), null);
});

test('the last row moves when the agent starts writing, when it answers, and when anyone writes', () => {
  const working = ownerSees('working');
  assert.equal(lastRow(ASKED, ownerSees('listening')), 'c_1');
  assert.equal(lastRow(ASKED, working), 'c_1:typing');
  assert.equal(lastRow(ANSWERED, working), 'r_1', 'the answer takes the typing row');
  assert.equal(lastRow(ASKED_AGAIN, working), 'r_2:typing');
});

test('only the owner asks the agent, and a private thread only takes private asks', () => {
  assert.deepEqual(composerModes('owner', null), ['reply', 'askall', 'askme']);
  assert.deepEqual(composerModes('phone', PLAIN), ['reply', 'askall', 'askme']);
  assert.deepEqual(composerModes('owner', PRIVATE_ASK), ['askme']);
  assert.deepEqual(composerModes('guest', PLAIN), ['reply']);
});

test('a thread is unread when someone else wrote after you last looked', () => {
  const seen = seenAll([ANSWERED]);
  assert.equal(isUnread(ANSWERED, seen, 'owner'), false);
  const later = thread(ask('c_1', 1), [answer('r_1', 2), say('r_2', 3, { author: 'guest' })]);
  assert.equal(isUnread(later, seen, 'owner'), true);
  const mine = thread(ask('c_1', 1), [answer('r_1', 2), say('r_2', 3)]);
  assert.equal(isUnread(mine, seen, 'owner'), false, 'your own words are never news');
  assert.equal(isUnread(GUEST_NOTE, seen, 'owner'), true, 'a thread you never saw');
  const deleted = thread(ask('c_1', 1), [
    answer('r_1', 2),
    say('r_2', 3, { author: 'guest', withdrawn: true, body: '' }),
  ]);
  assert.equal(isUnread(deleted, seen, 'owner'), false, 'a deleted message has nothing to read');
});

const isThreadC = (item) => item.id === 'c';
const numbers = (items) => items.map((item) => item.number);

test('the comment list counts each tab and puts new threads first', () => {
  const numbered = [
    { thread: thread(say('a', 1)), number: 1 },
    { thread: thread(say('b', 2), [], 'resolved'), number: 2 },
    { thread: thread(say('c', 3)), number: 3 },
  ];
  const open = listOf(numbered, { tab: 'open', isNew: isThreadC });
  assert.deepEqual(open.counts, { open: 2, resolved: 1, all: 3 });
  assert.deepEqual([numbers(open.fresh), numbers(open.earlier)], [[3], [1]]);
  assert.deepEqual(numbers(listOf(numbered, { tab: 'resolved', isNew: isThreadC }).earlier), [2]);
  assert.equal(listOf(numbered, { tab: 'all', isNew: isThreadC }).earlier.length, 2);
});

test('news says who and where', () => {
  const threads = [
    thread(say('c_1', 1), [answer('r_1', 2)]),
    thread(say('c_2', 3, { author: 'guest', guestName: 'Maya' })),
  ];
  const known = new Set(['c_1']);
  const news = newsOf(numberThreads(threads), known, 'owner');
  assert.deepEqual(
    news.map((item) => [item.comment.id, item.number]),
    [
      ['r_1', 1],
      ['c_2', 2],
    ],
  );
  assert.equal(newsText(news, 'owner'), '2 new comments');
  assert.equal(newsText([news[0]], 'owner'), 'Agent answered on 1');
  assert.equal(newsText([news[1]], 'owner'), 'Maya commented');
  const reply = { comment: say('r_9', 4, { author: 'guest', guestName: 'Maya' }), thread: threads[0], number: 1 };
  assert.equal(newsText([reply], 'owner'), 'Maya replied on 1');
});

const numbersOf = (threads) => numberThreads(threads).map(({ thread: { id }, number }) => `${number}:${id}`);

test('the owner and guests give the threads guests see the same numbers', () => {
  const asked = thread(ask('c_1', 1, { private: true }), [answer('r_1', 2, { private: true })]);
  const open = thread(say('c_2', 3, { author: 'guest' }));
  const gone = thread(say('c_3', 4, { author: 'guest', withdrawn: true, body: '' }), [
    answer('r_3', 5, { private: true }),
  ]);
  const kept = thread(say('c_4', 6, { author: 'guest', withdrawn: true, body: '' }), [say('r_4', 7)]);
  const later = thread(say('c_5', 8));
  assert.deepEqual(numbersOf([asked, open, gone, kept, later]), ['1:c_2', '2:c_4', '3:c_5', '4:c_1', '5:c_3']);
  assert.deepEqual(numbersOf([open, kept, later]), ['1:c_2', '2:c_4', '3:c_5'], 'what a guest gets');
});

test('a thread that is not published is numbered after those guests see, so theirs are the owner’s too', () => {
  const held = thread(say('c_1', 1, { isHeld: true }));
  const told = thread(say('c_2', 2));
  const published = thread(say('c_1', 1));
  assert.deepEqual(numbersOf([held, told]), ['1:c_2', '2:c_1']);
  assert.deepEqual(numbersOf([told]), ['1:c_2'], 'what a guest gets');
  assert.deepEqual(numbersOf([published, told]), ['1:c_1', '2:c_2'], 'published, by when it was started');
});

test('names on comments depend on who is looking', () => {
  const owner = { author: 'user' };
  const guest = { author: 'guest', guestName: 'Ana' };
  const me = { author: 'guest', guestName: 'Ben', mine: true };
  assert.deepEqual(
    [owner, guest, me, { author: 'agent' }].map((comment) => authorLabel(comment, 'owner')),
    ['You', 'Ana', 'You', 'Agent'],
  );
  assert.deepEqual(
    [authorLabel(owner, 'guest'), authorLabel(guest, 'guest'), authorLabel(me, 'guest')],
    ['Owner', 'Ana', 'You'],
  );
  assert.equal(authorLabel({ author: 'guest' }, 'guest'), 'Guest');
});

const sortedRemoval = (plan) => plan && { ...plan, remove: plan.remove.toSorted((a, b) => a.localeCompare(b)) };

test('deleting one message follows the cases the Go store follows too', () => {
  assert.ok(deletionCases.length > 0);
  for (const { name, viewer, guestId, comment, thread: given, expect } of deletionCases) {
    const told = (message) => ({ ...message, mine: guestId !== undefined && message.guestId === guestId });
    const seen = { ...told(given), replies: given.replies.map((reply) => told(reply)) };
    assert.deepEqual(sortedRemoval(deletionOf(seen, comment, viewer)), sortedRemoval(expect), name);
  }
});

test('a message that is not in the thread has nothing to delete', () => {
  assert.equal(deletionOf(GUEST_NOTE, 'c_404', 'owner'), null);
});

const noteFor = (given, commentId) => removalNote(given, deletionOf(given, commentId, 'owner'));

test('the confirm says what the delete takes away, and names its button for it', () => {
  const pair = thread(say('c_1', 1), [
    ask('r_1', 2, { deliveredAt: at(2) }),
    answer('r_2', 3, { askId: 'r_1' }),
    say('r_3', 4),
  ]);
  assert.deepEqual(noteFor(pair, 'c_1'), { text: 'This deletes the whole thread.', yes: 'Delete thread' });
  assert.deepEqual(noteFor(pair, 'r_1'), {
    text: 'This deletes the question and the agent’s answer.',
    yes: 'Delete both',
  });
  assert.deepEqual(noteFor(pair, 'r_2'), noteFor(pair, 'r_1'));
  assert.deepEqual(noteFor(pair, 'r_3'), { text: 'Delete this message?', yes: 'Delete' });
  const twice = thread(say('c_1', 1), [
    ask('r_1', 2),
    answer('r_2', 3, { askId: 'r_1' }),
    answer('r_3', 4, { askId: 'r_1' }),
  ]);
  assert.deepEqual(noteFor(twice, 'r_1'), {
    text: 'This deletes the question and the agent’s answers.',
    yes: 'Delete',
  });
});

test('a guest’s message that others depend on says it becomes a placeholder', () => {
  const mine = thread(say('c_1', 1, { author: 'guest', mine: true }), [say('r_1', 2, { author: 'guest' })]);
  const plan = deletionOf(mine, 'c_1', 'guest');
  assert.deepEqual(removalNote(mine, plan), {
    text: 'Others replied, so it shows as “Message deleted”.',
    yes: 'Delete',
  });
  assert.deepEqual(markedBy(plan), ['c_1']);
  assert.deepEqual(markedBy(deletionOf(ANSWERED, 'c_1', 'owner')), ['c_1', 'r_1']);
});

test('deleting an ask the agent has not answered warns about where it stands', () => {
  const working = thread(say('c_1', 1), [ask('r_1', 2, { deliveredAt: at(2) })]);
  assert.equal(
    noteFor(working, 'r_1').text,
    'Delete this message? The agent is working on this. Its answer will be dropped.',
  );
  const waiting = thread(say('c_1', 1), [ask('r_1', 2, { status: 'sent' })]);
  assert.equal(noteFor(waiting, 'r_1').text, 'Delete this message? It hasn’t reached the agent yet, so it won’t.');
  const first = thread(ask('c_1', 1, { deliveredAt: at(1) }));
  assert.equal(
    noteFor(first, 'c_1').text,
    'This deletes the whole thread. The agent is working on this. Its answer will be dropped.',
  );
  const done = thread(ask('c_1', 1), [answer('r_1', 2, { askId: 'c_1' })]);
  assert.equal(noteFor(done, 'c_1').text, 'This deletes the whole thread.');
  const stopped = thread(ask('c_1', 1, { deliveredAt: at(1), unansweredAt: at(2) }));
  assert.equal(noteFor(stopped, 'c_1').text, 'This deletes the whole thread.', 'nothing is working on it');
});

test('a deleted message reads “Message deleted” wherever its body would show, and is no news', () => {
  const gone = say('c_1', 1, { author: 'guest', guestName: 'Maya', body: '', withdrawn: true });
  assert.equal(bodyOf(gone), 'Message deleted');
  assert.equal(firstLine(bodyOf(gone)), 'Message deleted');
  const twoLines = say('c_2', 1, { body: 'First line\nsecond' });
  assert.equal(firstLine(bodyOf(twoLines)), 'First line');
  const threads = [thread(gone, [say('r_1', 2, { author: 'guest', guestName: 'Ana' })])];
  const news = newsOf(numberThreads(threads), new Set(), 'owner');
  assert.deepEqual(
    news.map((item) => item.comment.id),
    ['r_1'],
  );
});

test('agent status: what the dot says', () => {
  const claude = { label: 'Claude Code' };
  assert.deepEqual(agentStatus({ ...claude, state: 'listening' }, []), {
    state: 'listening',
    isWorking: false,
    tip: 'Agent is listening (Claude Code)',
  });
  assert.equal(agentStatus({ state: 'offline' }, []).tip, 'Agent isn’t connected');
  assert.equal(agentStatus({ ...claude, state: 'working' }, [ASKED]).tip, 'Agent is working on 1');
  const stopped = [ASKED, NO_ANSWER, NO_ANSWER];
  assert.equal(
    agentStatus({ ...claude, state: 'working' }, stopped).tip,
    'Agent is working on 1',
    'a stopped ask is not counted',
  );
  assert.equal(agentStatus({ ...claude, state: 'working' }, [NO_ANSWER]).tip, 'Agent is working (Claude Code)');
});

test('agent status: a page that lost fusen says so, whatever the agent was doing', () => {
  const lost = { state: 'working', label: 'Claude Code' };
  assert.deepEqual(agentStatus(lost, [ASKED], 'stopped'), {
    state: 'stopped',
    isWorking: false,
    tip: 'fusen isn’t running',
  });
  assert.deepEqual(agentStatus(lost, [ASKED], 'updating'), {
    state: 'updating',
    isWorking: false,
    tip: 'fusen is updating',
  });
  assert.equal(agentStatus({ state: 'listening' }, [], null).state, 'listening', 'and it goes back once fusen is');
});

test('the bar and the menu per viewer', () => {
  assert.deepEqual(barTools('owner', false), ['share', 'more']);
  assert.deepEqual(barTools('guest', false), ['more']);
  assert.deepEqual(barTools('owner', true), []);
  assert.deepEqual(menuRows('owner', {}), ['theme', 'fold']);
  assert.deepEqual(menuRows('guest', {}), ['name', 'theme', 'fold']);
  assert.deepEqual(menuRows('phone', {}), ['theme', 'fold']);
});

test('the website is last in the owner’s menu, and on the bar itself for a collaborator', () => {
  const site = { hasSite: true };
  assert.deepEqual(menuRows('owner', site), ['theme', 'fold', 'website']);
  assert.deepEqual(menuRows('phone', site), ['theme', 'fold', 'website']);
  assert.deepEqual(menuRows('guest', site), ['name', 'theme', 'fold']);
  assert.equal(isSiteOnBar('owner'), false);
  assert.equal(isSiteOnBar('phone'), false);
  assert.equal(isSiteOnBar('guest'), true);
});

test('an update on offer puts its row on top of the owner menu only', () => {
  const asked = { canUpdate: true };
  assert.deepEqual(menuRows('owner', asked), ['update', 'theme', 'fold']);
  assert.deepEqual(menuRows('guest', asked), ['name', 'theme', 'fold']);
  assert.deepEqual(menuRows('phone', asked), ['theme', 'fold']);
});

test('a tab keeps the first server version it hears and notices any other', () => {
  assert.deepEqual(heardVersion(null, 'v0.1.0'), { first: 'v0.1.0', isNew: false });
  assert.deepEqual(heardVersion('v0.1.0', 'v0.1.0'), { first: 'v0.1.0', isNew: false });
  assert.deepEqual(heardVersion('v0.1.0', 'v0.2.0'), { first: 'v0.1.0', isNew: true });
});

const overview = (current, status) => ({ current, latest: 'v0.2.0', available: true, status });
const status = (state) => ({ to: 'v0.2.0', state, step: 'worker', error: 'no', at: '2026-12-11T10:00:05Z' });

const outcomeOf = (current, saved) => updateOutcome(overview(current, saved), 'v0.1.0');

const news = (own, isReplaced, serverLost) => updateNews({ own, isReplaced, serverLost });

test('one thing is said about updates: it failed, then it is done, then it is under way', () => {
  const busy = { text: 'Updating fusen to v2…', isBusy: true };
  const failed = { text: 'Update failed.', tone: 'bad' };
  assert.equal(news(null, false, null), null);
  assert.equal(news(null, false, 'updating'), 'updating');
  assert.equal(news(null, false, 'stopped'), null, 'the toolbar says that fusen isn’t running');
  assert.equal(news(null, true, null), 'updated');
  assert.equal(news(null, true, 'updating'), 'updating', 'a second update, before the tab was loaded again');
  assert.equal(news(busy, false, 'updating'), 'own', 'the tab it was started from names the version');
  assert.equal(news(busy, false, 'stopped'), null, 'an update fusen didn’t come back from is over');
  assert.equal(news(busy, true, null), 'updated');
  assert.equal(news(failed, true, null), 'own');
});

test('an update is running until the server reports another version or the update failed', () => {
  assert.equal(outcomeOf('v0.1.0', null), 'running');
  assert.equal(outcomeOf('v0.1.0', status('running')), 'running');
  assert.equal(outcomeOf('v0.2.0', status('running')), 'done');
  assert.equal(outcomeOf('v0.1.0', status('failed')), 'failed');
});

const view = { width: 1200, height: 800 };
const bar = { width: 300, height: 44 };

test('the bar starts at the bottom centre and a dragged spot round-trips', () => {
  assert.deepEqual(barBox(null, bar, view), { x: 450, y: 740, width: 300, height: 44 });
  const box = barBox({ fx: 0.2, fy: 0.1 }, bar, view);
  const spot = spotOf(box.x, box.y, bar, view);
  assert.ok(Math.abs(spot.fx - 0.2) < 0.002 && Math.abs(spot.fy - 0.1) < 0.002, JSON.stringify(spot));
  assert.deepEqual(
    barBox({ fx: 5, fy: -1 }, bar, view),
    { x: 888, y: 12, width: 300, height: 44 },
    'spots are clamped',
  );
});

test('pop-ups open away from the nearest edge and line up with the bar by thirds', () => {
  const bottomLeft = barBox({ fx: 0, fy: 1 }, bar, view);
  const topRight = barBox({ fx: 1, fy: 0 }, bar, view);
  assert.equal(dockSide(bottomLeft, view), 'left');
  assert.equal(dockSide(barBox(null, bar, view), view), 'center');
  assert.equal(dockSide(topRight, view), 'right');
  assert.deepEqual(dockStart(bottomLeft, view), { isBelow: false, side: 'left', edge: 732 });
  assert.deepEqual(dockStart(topRight, view), { isBelow: true, side: 'right', edge: 64 });
});

test('pop-ups stack nearest first and stay on screen', () => {
  const box = barBox(null, bar, view);
  const start = dockStart(box, view);
  const first = placePop(start, box, view, { width: 400, height: 200 });
  assert.deepEqual([first.left, first.top], [400, 532]);
  const second = placePop(first.next, box, view, { width: 200, height: 40 });
  assert.deepEqual([second.left, second.top], [500, 484]);
  const wide = placePop(start, box, view, { width: 1300, height: 50 });
  assert.equal(wide.left, 12);
  assert.equal(roomAt(start, view), 720);
  assert.equal(roomAt({ isBelow: true, edge: 790 }, view), 160, 'never less than a usable minimum');
});

test('the page keeps clear of the bar, and of a phone sheet above it', () => {
  const box = barBox(null, bar, view);
  assert.deepEqual(keepClear(box, view), { top: 0, bottom: 68 });
  const sheet = { x: 12, y: 300, width: 1176, height: 430 };
  assert.deepEqual(keepClear({ ...box, reach: unionOf(box, sheet) }, view), { top: 0, bottom: 508 });
  const top = barBox({ fx: 0.5, fy: 0 }, bar, view);
  assert.deepEqual(keepClear(top, view), { top: 64, bottom: 0 });
  assert.deepEqual(keepClear(null, view), { top: 0, bottom: 0 });
});

test('the page gets room to scroll out from under the bar, and only the bar', () => {
  const box = barBox(null, bar, view);
  const sheet = { x: 12, y: 300, width: 1176, height: 430 };
  assert.deepEqual(roomForBar({ ...box, reach: unionOf(box, sheet) }, view), { top: 0, bottom: 68 });
  assert.deepEqual(roomForBar(barBox({ fx: 0.5, fy: 0 }, bar, view), view), { top: 64, bottom: 0 });
  assert.deepEqual(roomForBar(null, view), { top: 0, bottom: 0 });
});

const ana = { key: 'a1', name: 'Ana', role: 'guest', where: 'cloudflare' };
const nameless = { key: 'b2', role: 'guest', where: 'wifi' };
const owner = { key: 'owner', role: 'owner', where: 'phone' };

test('people are named and placed in plain words', () => {
  assert.deepEqual(
    [ana, nameless, owner].map((person) => [personName(person), placeOf(person)]),
    [
      ['Ana', 'On the Cloudflare link'],
      ['Guest', 'On the wifi link'],
      ['Owner', 'On their phone'],
    ],
  );
  assert.equal(hereText([ana, owner]), '3 here: you, Ana, Owner');
});

test('only people this tab has never seen are announced, together in one line', () => {
  assert.deepEqual(newcomers(new Set(['a1']), [ana, nameless]), [nameless]);
  assert.equal(joinedText([ana]), 'Ana opened the page');
  assert.equal(joinedText([ana, nameless]), 'Ana and Guest opened the page');
  assert.equal(joinedText([ana, nameless, owner]), 'Ana and 2 others opened the page');
});

const WINDOW = { width: 1280, height: 800 };
const ROOM = cardRoom({ x: 0, y: 0 }, WINDOW, { top: 0, bottom: 0 });
const CARD = { width: 320, height: 300 };

test('a card with no pin sits at the top of the room, in the middle, and may be as wide as the room', () => {
  const box = centredCard(CARD, ROOM);
  assert.deepEqual(
    [box.left + box.width / 2, box.top, box.side, box.edge],
    [(ROOM.left + ROOM.right) / 2, ROOM.top, 'right', 'bottom'],
  );
  assert.equal(fitCard({ width: 5000, height: 300 }, ROOM, null).width, ROOM.right - ROOM.left);
});

test('the Comment button stands above the selected text, or under it where there is no room above', () => {
  const above = bubbleTop({ y: 300, bottom: 325 }, ROOM);
  assert.ok(above < 300 && above > 250);
  const under = bubbleTop({ y: 0, bottom: 25 }, ROOM);
  assert.equal(under - 25, 300 - above - BUBBLE_HEIGHT, 'as far under it as above it');
  const underBar = cardRoom({ x: 0, y: 0 }, WINDOW, { top: 64, bottom: 0 });
  assert.ok(bubbleTop({ y: 80, bottom: 105 }, underBar) > 105, 'the bar takes the room above');
});

test('the Comment button is in the window while any of the selected text is', () => {
  const scrolled = cardRoom({ x: 0, y: 1000 }, WINDOW, { top: 0, bottom: 68 });
  const isIn = (top) => top >= scrolled.top && top + BUBBLE_HEIGHT <= scrolled.bottom;
  assert.ok(isIn(bubbleTop({ y: 900, bottom: 1900 }, scrolled)), 'text that fills the window');
  assert.ok(isIn(bubbleTop({ y: 1780, bottom: 1805 }, scrolled)), 'text beside the bar');
  const away = bubbleTop({ y: 300, bottom: 325 }, scrolled);
  assert.ok(away < 300, 'text that is scrolled away keeps it');
});

const spotsOf = ({ points = {}, placeless = [], gone = [], away = [], marks = {} } = {}) => ({
  points,
  placeless: new Set(placeless),
  gone: new Set(gone),
  away: new Set(away),
  marks: new Map(Object.entries(marks)),
});

// A note that says something broke or changed, and one that only says where the comment is.
const warning = (words) => ({ words, isWarning: true });
const quiet = (words) => ({ words, isWarning: false });

test('a spot that the page can’t find is told apart from one that is hidden on it', () => {
  const onText = { id: 'c_1', anchor: { quote: 'The new retry line' } };
  const onElement = { id: 'c_1', anchor: { selector: '#chart' } };
  const onPage = { id: 'c_1', anchor: null };
  const lost = spotsOf({ points: { c_1: null }, gone: ['c_1'] });
  const hidden = spotsOf({ points: { c_1: null } });
  for (const onSpot of [onText, onElement]) {
    assert.deepEqual(spotNote(onSpot, lost), warning('Can’t find this part on the page anymore'));
    assert.equal(spotChange(onSpot, lost), 'Can’t find this part on the page anymore');
    assert.deepEqual(spotNote(onSpot, hidden), quiet('Its spot isn’t on the page now'));
    assert.equal(spotChange(onSpot, hidden), '', 'the list says nothing about a spot that is only out of sight');
  }
  assert.equal(spotNote(onText, spotsOf()), null, 'not looked for yet');
  assert.equal(spotNote(onText, spotsOf({ points: { c_1: { x: 1, y: 2 } } })), null);
  assert.equal(spotNote(onPage, lost), null, 'a comment on the page as a whole has no spot');
  assert.equal(spotChange(onPage, lost), '');
});

test('a comment whose spot was never saved says so quietly: nothing broke', () => {
  const onElement = { id: 'c_1', anchor: { selector: '#chart' } };
  const placeless = spotsOf({ points: { c_1: null }, placeless: ['c_1'] });
  assert.deepEqual(spotNote(onElement, placeless), quiet('Its spot on the page wasn’t saved'));
  assert.equal(spotChange(onElement, placeless), 'Its spot on the page wasn’t saved');
  assert.equal(spotNote({ id: 'c_1', anchor: null }, placeless), null, 'a comment on the page as a whole');
});

test('a spot on another screen, and one that changed, say so whether or not they are in sight', () => {
  const onText = { id: 'c_1', anchor: { quote: 'The new retry line' } };
  const away = spotsOf({ points: { c_1: null }, away: ['c_1'] });
  assert.deepEqual(spotNote(onText, away), quiet('On another screen of this page'));
  assert.equal(spotChange(onText, away), 'On another screen of this page');
  const notes = {
    removed: 'This part was removed or moved',
    changed: 'This part changed since the comment',
    unsure: 'Another copy of this part was added or removed, so it may be about the one beside it',
  };
  for (const [mark, words] of Object.entries(notes)) {
    const placed = spotsOf({ points: { c_1: { x: 1, y: 2 } }, marks: { c_1: mark } });
    assert.deepEqual(spotNote(onText, placed), warning(words));
    assert.equal(spotChange(onText, placed), words);
    const outOfSight = spotsOf({ points: { c_1: null }, marks: { c_1: mark } });
    assert.deepEqual(spotNote(onText, outOfSight), warning(words), 'out of sight');
  }
  assert.equal(spotChange({ id: 'c_2', anchor: onText.anchor }, away), '', 'another comment');
});

test("a card sits on the pin's right, level with it, and grows away from it and down", () => {
  const box = cardBox({ x: 100, y: 200 }, CARD, ROOM);
  assert.deepEqual([box.left, box.top, box.side, box.edge], [138, 172, 'right', 'bottom']);
  const nearRight = cardBox({ x: 1100, y: 200 }, CARD, ROOM);
  assert.deepEqual([nearRight.left, nearRight.side], [770, 'left']);
  const low = cardBox({ x: 100, y: 700 }, CARD, ROOM);
  assert.deepEqual([low.top + low.height, low.edge], [ROOM.bottom, 'top']);
});

test('a card stays beside a pin that has scrolled out of the window', () => {
  const scrolled = cardRoom({ x: 0, y: 1000 }, WINDOW, { top: 0, bottom: 60 });
  const above = { x: 100, y: 200 };
  const below = { x: 100, y: 2400 };
  for (const pin of [above, below]) {
    const box = cardBox(pin, CARD, scrolled);
    assert.deepEqual([box.left, box.top, box.edge], [138, pin.y - 28, 'bottom'], JSON.stringify(pin));
  }
  // The pin left the window going up, so the card is still fitted from side to side.
  const nearRight = cardBox({ x: 1100, y: 200 }, CARD, scrolled);
  assert.deepEqual([nearRight.left, nearRight.top, nearRight.side], [770, 172, 'left']);
  // And a pin that left it sideways has its card fitted from top to bottom.
  const sideways = cardRoom({ x: 3000, y: 0 }, WINDOW, { top: 0, bottom: 0 });
  const low = cardBox({ x: 1100, y: 700 }, CARD, sideways);
  assert.deepEqual([low.left, low.side, low.top + low.height], [1138, 'right', sideways.bottom]);
});

test('a card is fitted into the window while any part of its pin is in it', () => {
  const scrolled = cardRoom({ x: 0, y: 1000 }, WINDOW, { top: 0, bottom: 0 });
  const atTheTop = cardBox({ x: 100, y: 1001 }, CARD, scrolled);
  assert.equal(atTheTop.top, scrolled.top);
  const atTheBottom = cardBox({ x: 100, y: 1827 }, CARD, scrolled);
  assert.deepEqual([atTheBottom.top + atTheBottom.height, atTheBottom.edge], [scrolled.bottom, 'top']);
  const atTheRight = cardBox({ x: 1279, y: 1400 }, CARD, scrolled);
  assert.deepEqual([atTheRight.left, atTheRight.side], [949, 'left']);
});

test('dragging the corner grows the card away from its pin, and the near side stays put', () => {
  const start = cardBox({ x: 100, y: 200 }, CARD, ROOM);
  const grown = resizedCard(start, { x: 200, y: 150 }, ROOM);
  assert.deepEqual([grown.left, grown.top, grown.width, grown.height], [138, 172, 520, 450]);
  const leftSide = cardBox({ x: 1100, y: 200 }, CARD, ROOM);
  const wider = resizedCard(leftSide, { x: -100, y: 0 }, ROOM);
  assert.equal(wider.left + wider.width, leftSide.left + leftSide.width);
  assert.equal(wider.width, 420);
});

test('dragged past the window, the card stops at its edge; dragged in, at the smallest card', () => {
  const start = cardBox({ x: 100, y: 200 }, CARD, ROOM);
  const huge = resizedCard(start, { x: 5000, y: 5000 }, ROOM);
  assert.equal(huge.left + huge.width, ROOM.right);
  assert.equal(huge.top + huge.height, ROOM.bottom);
  const tiny = resizedCard(start, { x: -5000, y: -5000 }, ROOM);
  assert.deepEqual([tiny.width, tiny.height, tiny.left, tiny.top], [MIN_CARD.width, MIN_CARD.height, 138, 172]);
  const leftSide = cardBox(
    { x: 400, y: 200 },
    { width: 340, height: 300 },
    cardRoom({ x: 0, y: 0 }, { width: 760, height: 800 }, { top: 0, bottom: 0 }),
  );
  const toLeftEdge = resizedCard(
    leftSide,
    { x: -5000, y: 0 },
    cardRoom({ x: 0, y: 0 }, { width: 760, height: 800 }, { top: 0, bottom: 0 }),
  );
  assert.equal(toLeftEdge.left, 8);
});

test("a card the window pushed up grows upward, its bottom on the window's bottom", () => {
  const start = cardBox({ x: 100, y: 700 }, CARD, ROOM);
  const taller = resizedCard(start, { x: 0, y: -200 }, ROOM);
  assert.deepEqual([taller.top + taller.height, taller.height], [ROOM.bottom, 500]);
  const tallest = resizedCard(start, { x: 0, y: -5000 }, ROOM);
  assert.equal(tallest.top, ROOM.top);
  const shrunk = resizedCard(start, { x: 0, y: 5000 }, ROOM);
  assert.equal(shrunk.top + shrunk.height, ROOM.bottom);
  assert.ok(shrunk.top <= start.natural, 'it never leaves the bottom to float above it');
});

test('letting go does not move the card: placing the new size puts it where the drag left it', () => {
  const pins = [
    { x: 100, y: 200 },
    { x: 1100, y: 200 },
    { x: 100, y: 700 },
    { x: 1100, y: 760 },
  ];
  for (const pin of pins) {
    const start = cardBox(pin, CARD, ROOM);
    for (const move of [
      { x: 150, y: 120 },
      { x: -60, y: -80 },
      { x: 4000, y: -4000 },
      { x: -4000, y: 4000 },
    ]) {
      const dragged = resizedCard(start, move, ROOM);
      const placed = cardBox(pin, { width: dragged.width, height: dragged.height }, ROOM, start.side);
      assert.deepEqual([placed.left, placed.top], [dragged.left, dragged.top], JSON.stringify({ pin, move }));
    }
  }
});

test('a remembered size shrinks to fit a smaller window, on the roomier side of the pin', () => {
  const small = cardRoom({ x: 0, y: 0 }, { width: 760, height: 500 }, { top: 0, bottom: 60 });
  assert.deepEqual(fitCard({ width: 900, height: 900 }, small, { x: 300, y: 100 }), { width: 410, height: 424 });
  assert.deepEqual(fitCard({ width: 100, height: 100 }, small, { x: 300, y: 100 }), MIN_CARD);
  const fitted = fitCard({ width: 900, height: 300 }, small, { x: 300, y: 100 });
  const box = cardBox({ x: 300, y: 100 }, fitted, small);
  assert.ok(box.left >= small.left && box.left + box.width <= small.right, JSON.stringify(box));
});

test('pins on one spot fan out to the right, and pins apart stay where they are', () => {
  const step = 32;
  const spot = { x: 100, y: 200 };
  assert.deepEqual(fanOut([spot, spot, spot]), [spot, { x: 100 + step, y: 200 }, { x: 100 + 2 * step, y: 200 }]);
  const near = { x: 103, y: 205 };
  assert.deepEqual(fanOut([spot, near]), [spot, { x: 103 + step, y: 205 }], 'a pin mostly covering another moves too');
  const nextLine = { x: 100, y: 227 };
  const farRight = { x: 140, y: 200 };
  assert.deepEqual(fanOut([spot, nextLine, farRight]), [spot, nextLine, farRight], 'pins that only touch stay put');
  const besideMoved = { x: 130, y: 200 };
  assert.deepEqual(
    fanOut([spot, spot, besideMoved]),
    [spot, { x: 100 + step, y: 200 }, { x: 130 + step, y: 200 }],
    'a pin that lands on a moved pin moves on',
  );
});

test('the page gets room for the bar under its end, the same wherever the bar sits', () => {
  assert.equal(roomUnder(null), 0, 'no room before the bar is laid out');
  const atBottom = { x: 400, y: 840, width: 360, height: 43.5 };
  const atTop = { ...atBottom, y: 12 };
  assert.equal(roomUnder(atBottom), 44 + 16 + 8);
  assert.equal(roomUnder(atTop), roomUnder(atBottom), 'moving the bar never changes the length of the page');
  const withSheet = { ...atBottom, reach: { ...atBottom, y: atBottom.y - 300, height: atBottom.height + 300 } };
  assert.equal(roomUnder(withSheet), 344 + 16 + 8, 'as much room as the bar and what is docked on it keep clear');
});

test('Escape closes the big view of a thread’s photos before the thread, and closing the thread closes both', () => {
  const open = uiReducer({ ...initialUi, openId: 'c1' }, { type: 'viewBig', change: 2 });
  assert.equal(open.bigChange, 2);
  const shut = uiReducer(open, { type: 'key', key: 'Escape' });
  assert.deepEqual([shut.bigChange, shut.openId], [null, 'c1']);
  assert.equal(uiReducer(open, { type: 'closeBig' }).openId, 'c1');
  assert.equal(uiReducer(open, { type: 'togglePopover', id: 'c2' }).bigChange, null);
  assert.equal(uiReducer(open, { type: 'closePopovers' }).bigChange, null);
});

test('only the owner’s comments and one’s own say which buttons to press again', () => {
  const anchor = { selector: '#total', opens: ['#send'] };
  assert.deepEqual(anchorToShow({ author: 'user', anchor }), anchor);
  assert.deepEqual(anchorToShow({ author: 'guest', mine: true, anchor }), anchor);
  assert.deepEqual(anchorToShow({ author: 'guest', anchor }), { ...anchor, opens: undefined });
  assert.deepEqual(anchorToShow({ author: 'guest', mine: false, anchor }), { ...anchor, opens: undefined });
  assert.equal(anchorToShow({ author: 'guest', anchor: null }), null);
});
