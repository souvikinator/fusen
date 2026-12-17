import { BLANK } from './state.js';

const ON_CAUSE = { part: 'cause', x: 0.62, y: 0.78, quote: 'one query per item instead of one per cart' };
const ASK_FIX = 'Which release fixes this?';
const SHIP_IT = 'Looks right. Ship it.';
const FIX = 'Added the fix to the cause: 4.12.1 checks stock once per cart.';
const MY_PR = 'Did my PR cause this?';
const NOT_YOURS = 'No. It came in with the 4.12.0 cart refactor.';

const question = (ask) => ({ id: 'c1', anchor: ON_CAUSE, author: 'user', body: ASK_FIX, ask, replies: [] });
const withReply = (threads, reply) => [{ ...threads[0], replies: [...threads[0].replies, reply] }];
const askedPrivately = (threads, body, ask) => withReply(threads, { author: 'user', body, ask, private: true });

const asked = [question('queued')];
const taken = [question('taken')];
const answered = withReply(taken, { author: 'agent', body: FIX });
const fixed = { threads: answered, edited: ['cause'] };
const answeredPrivately = withReply(askedPrivately(answered, MY_PR, 'taken'), {
  author: 'agent',
  body: NOT_YOURS,
  private: true,
});
const followedUp = { ...fixed, threads: answeredPrivately };

const TYPE_EVERY = 38;
const typed = (from, text, page) =>
  [...text].map((_, index) => ({ at: from + index * TYPE_EVERY, page: { ...page, typing: text.slice(0, index + 1) } }));
const typedUntil = (from, text) => from + text.length * TYPE_EVERY;

function scene(key, device, steps) {
  const frames = steps.map((step, index) => ({
    at: step.at,
    say: steps.slice(0, index + 1).findLast((earlier) => earlier.say !== undefined).say,
    page: { ...BLANK, ...step.page },
  }));
  return { key, device, frames };
}

const WAITING = 'Waiting for your comments';
const WORKING = 'Got a question on checkout-rca.html';

const menuOpen = { mode: 'reply', isMenuOpen: true };
const picked = (mode) => ({ mode, isMenuOpen: false });
const privateMode = picked('askme');

function askPrivately(from, text, page) {
  const menuAt = typedUntil(from, text) + 300;
  const pickedAt = menuAt + 800;
  const sentAt = pickedAt + 700;
  const takenAt = sentAt + 500;
  const full = { ...page, typing: text };
  const sent = (ask) => ({ ...page, threads: askedPrivately(page.threads, text, ask), pick: privateMode });
  return [
    ...typed(from, text, page),
    { at: menuAt, page: { ...full, pick: menuOpen } },
    { at: pickedAt, page: { ...full, pick: privateMode } },
    { at: sentAt, page: sent('queued') },
    { at: takenAt, say: WORKING, page: { ...sent('taken'), agent: 'working' } },
  ];
}

const commenting = { mode: 'comment', composer: { anchor: ON_CAUSE }, focusPart: 'cause' };
const TYPE_COMMENT = 1250;
const written = { ...commenting, typing: ASK_FIX };

const COLLABORATORS = [
  {
    name: 'Maya',
    color: '#6d5dfc',
    anchor: { part: 'chart', x: 0.57, y: 0.2, quote: 'p99 latency' },
    opensLeftOnPhone: true,
    says: 'Mark the 14:02 deploy here.',
  },
  {
    name: 'Ravi',
    color: '#0d9f8f',
    anchor: { part: 'mins', x: 0.38, y: 0.3, quote: '98 min' },
    opensLeftOnPhone: true,
    says: 'Why did the rollback take so long?',
  },
  {
    name: 'Jo',
    color: '#e5487a',
    anchor: { part: 'cause', x: 0.3, y: 0.3, quote: 'stock check' },
    says: 'Can 4.12.1 go out today?',
  },
];
const PANEL_CLOSES = 1100;
const TURN = 1700;
const STEP_AT = [0, 500, 1500];

const guestComment = (guest) => ({
  id: guest.name,
  anchor: guest.anchor,
  author: 'guest',
  name: guest.name,
  body: guest.says,
  replies: [],
});

function collaborating(turn, step) {
  const here = COLLABORATORS.slice(0, turn + 1);
  const posted = here.slice(0, step === 2 ? turn + 1 : turn);
  const latest = posted.at(-1);
  return {
    ...followedUp,
    threads: [...answeredPrivately, ...posted.map((guest) => guestComment(guest))],
    cursors: here.map((guest, index) => ({ ...guest, says: index === turn && step === 1 ? guest.says : '' })),
    toast: latest ? { text: `${latest.name} commented`, who: { author: 'guest', name: latest.name } } : null,
    focusPart: COLLABORATORS[turn].anchor.part,
  };
}

const collaboration = COLLABORATORS.flatMap((_, turn) =>
  STEP_AT.map((at, step) => ({ at: PANEL_CLOSES + turn * TURN + at, page: collaborating(turn, step) })),
);

const reading = { ...fixed, changed: ['cause'], openId: 'c1', focusPart: 'cause' };
const ROOM_AT = 2000;
const makingRoom = { ...reading, changed: [], deskFocus: 'cause' };
const TYPE_FOLLOW_UP = 2600;
const followingUp = askPrivately(TYPE_FOLLOW_UP, MY_PR, makingRoom);
const ANSWERED_AT = followingUp.at(-1).at + 1800;

const replying = { ...followedUp, openId: 'c1', focusPart: 'cause' };
const TYPE_REPLY = 1100;
const shipping = askPrivately(TYPE_REPLY, SHIP_IT, replying);
const shipped = shipping.at(-1);
const FOLDED_AT = shipped.at + 1500;
const CLOSED_AT = FOLDED_AT + 1300;

export const SCENES = [
  scene('written', 'desk', [{ at: 0, say: 'Opened checkout-rca.html with fusen', page: {} }]),
  scene('point', 'desk', [
    { at: 0, say: WAITING, page: {} },
    { at: 350, page: { mode: 'comment' } },
    { at: 900, page: commenting },
    ...typed(TYPE_COMMENT, ASK_FIX, commenting),
  ]),
  scene('ask', 'desk', [
    { at: 0, say: WAITING, page: written },
    { at: 700, page: { ...written, pick: menuOpen } },
    { at: 1500, page: { ...written, pick: picked('askall') } },
    { at: 2300, page: { threads: asked, focusPart: 'cause' } },
    { at: 2700, say: WORKING, page: { threads: taken, agent: 'working', focusPart: 'cause' } },
    { at: 3500, page: { threads: taken, agent: 'working', openId: 'c1', focusPart: 'cause' } },
  ]),
  scene('fixed', 'desk', [
    {
      at: 0,
      say: 'Edited the file and answered',
      page: {
        ...fixed,
        changed: ['cause'],
        toast: { text: 'Agent answered on 1', who: { author: 'agent', name: 'Agent' } },
      },
    },
    { at: 1300, page: reading },
    { at: ROOM_AT, page: makingRoom },
    ...followingUp,
    {
      at: ANSWERED_AT,
      say: 'Answered you privately',
      page: { ...makingRoom, threads: answeredPrivately, pick: privateMode },
    },
  ]),
  scene('share', 'desk', [{ at: 0, say: WAITING, page: { ...followedUp, isSharing: true } }, ...collaboration]),
  scene('phone', 'phone', [
    { at: 0, say: WAITING, page: { ...followedUp, focusPart: 'cause' } },
    { at: 600, page: replying },
    ...shipping,
    { at: FOLDED_AT, page: { ...shipped.page, isSheetFolded: true } },
    { at: CLOSED_AT, page: { ...shipped.page, openId: null } },
  ]),
];

export const stillOf = (story) => ({ ...story, frames: [{ ...story.frames.at(-1), at: 0 }] });
