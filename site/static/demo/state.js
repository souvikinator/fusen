export const BLANK = Object.freeze({
  threads: [],
  agent: 'listening',
  mode: 'browse',
  openId: null,
  composer: null,
  typing: '',
  pick: { mode: 'reply', isMenuOpen: false },
  edited: [],
  changed: [],
  toast: null,
  isSharing: false,
  isSheetFolded: false,
  focusPart: null,
  deskFocus: null,
  cursors: [],
});

export function pinsOf(state) {
  const pins = state.threads.map((thread, index) => ({
    thread,
    anchor: thread.anchor,
    number: index + 1,
    isOpen: thread.id === state.openId,
  }));
  return state.composer
    ? [...pins, { thread: null, anchor: state.composer.anchor, number: pins.length + 1, isOpen: true }]
    : pins;
}

export const openPin = (state) => pinsOf(state).find((pin) => pin.isOpen) ?? null;

const MINUTE = 60_000;
const NOW = Date.now();

const STATUS = { queued: 'sent', taken: 'delivered' };

function forComment(comment, { id, createdAt }) {
  return {
    ...comment,
    id,
    createdAt,
    guestName: comment.name,
    status: STATUS[comment.ask] ?? 'posted',
    ...(comment.ask && { sentAt: createdAt }),
  };
}

export function forOverlay(thread) {
  const messages = [thread, ...thread.replies];
  const stamp = (index) => ({
    id: index === 0 ? thread.id : `${thread.id}-${index}`,
    createdAt: new Date(NOW - (messages.length - 1 - index) * MINUTE).toISOString(),
  });
  return {
    ...forComment(thread, stamp(0)),
    anchor: { quote: thread.anchor.quote },
    replies: thread.replies.map((reply, index) => ({ ...forComment(reply, stamp(index + 1)), replies: [] })),
  };
}

const SEEN_ALL = '9999-12-31T23:59:59.999Z';

// Every spot a demo comment points at is on the page.
export const SPOTS = { gone: new Set(), points: {} };

export const composerOf = ({ composer }) => composer && { x: 0, y: 0, anchor: { quote: composer.anchor.quote } };

export const lookOf = (state, viewer) => ({ viewer, agentState: state.agent, lastSeenOf: () => SEEN_ALL });
