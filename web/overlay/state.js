// Keep import-free: the Worker bundles this file on its own.
export const initialUi = {
  mode: 'browse',
  openId: null,
  composer: null,
  drafts: 0,
  bubble: null,
  panel: null,
  listTab: 'open',
  flashId: null,
  isFolded: false,
  isSheetFolded: false,
  // The change the big view of the open thread's photos shows, or null while it is closed.
  bigChange: null,
  hasPages: false,
};

const withoutPopovers = (state) => ({
  ...state,
  openId: null,
  composer: null,
  isSheetFolded: false,
  bigChange: null,
});

// What opens takes the place of everything else that is open, and of the Comment bubble on selected text.
const cleared = (state) => ({ ...withoutPopovers(state), bubble: null, panel: null });

// Comment mode starts with the page clear: an open panel, such as the Comments list on a phone, would take the click
// meant for the page.
function withMode(state, mode) {
  return mode === 'comment' ? { ...cleared(state), mode } : { ...state, mode };
}

const docked = { isSheetFolded: false };

export const draftIdOf = ({ composer, drafts }) => (composer ? `draft_${drafts}` : null);

// A comment that is being written keeps the number it began with, however often its box moves, and whether it was made
// with the Comment tool or on selected text.
function withDraft(state, composer) {
  const drafts = state.drafts + 1;
  const began = state.composer?.began ?? drafts;
  return {
    ...state,
    ...docked,
    composer: { ...composer, began, isByTool: state.mode === 'comment' },
    drafts,
    panel: null,
  };
}

const togglePanel = (state, panel) => ({ ...cleared(state), panel: state.panel === panel ? null : panel });

function onKey(state, key) {
  switch (key.toLowerCase()) {
    case 'c': {
      return withMode(state, state.mode === 'comment' ? 'browse' : 'comment');
    }
    case 'v': {
      return withMode(state, 'browse');
    }
    case 'p': {
      return state.hasPages ? togglePanel(state, 'pages') : state;
    }
    case 'escape': {
      if (state.bigChange !== null) {
        return { ...state, bigChange: null };
      }
      if (state.panel !== null) {
        return { ...state, panel: null };
      }
      const hasPopover = state.composer !== null || state.openId !== null;
      return hasPopover ? withoutPopovers(state) : withMode(state, 'browse');
    }
    default: {
      return state;
    }
  }
}

const transitions = {
  mode: (state, action) => withMode(state, action.mode),
  key: (state, action) => onKey(state, action.key),
  // The page's own scripts can post "pin" too, so it only counts while the Comment tool is on. With a comment box
  // open it moves that box: a comment that is not posted yet goes where the last click on the page was.
  pin: (state, action) => (state.mode === 'comment' ? { ...withDraft(state, action.composer), openId: null } : state),
  comment: (state, action) => ({ ...withDraft(state, action.composer), bubble: null }),
  draftPlaced: (state, { points }) => {
    const id = draftIdOf(state);
    const place = id && points[id];
    return place ? { ...state, composer: { ...state.composer, ...place } } : state;
  },
  selection: (state, action) => ({ ...state, bubble: action.bubble }),
  togglePopover: (state, action) => ({ ...cleared(state), openId: state.openId === action.id ? null : action.id }),
  goto: (state, action) => ({ ...cleared(state), mode: 'browse', openId: action.id, flashId: action.id }),
  flashed: (state) => ({ ...state, flashId: null }),
  closePopovers: withoutPopovers,
  viewBig: (state, action) => ({ ...state, bigChange: action.change }),
  closeBig: (state) => ({ ...state, bigChange: null }),
  // The next comment may have been started while this one was on its way.
  posted: (state, { composer }) =>
    state.composer && state.composer.began !== composer.began
      ? state
      : { ...state, composer: null, mode: composer.isByTool ? 'browse' : state.mode },
  togglePanel: (state, action) => togglePanel(state, action.panel),
  openPanel: (state, action) => ({ ...cleared(state), panel: action.panel }),
  closePanel: (state) => ({ ...state, panel: null }),
  pageClick: (state) => ({ ...withoutPopovers(state), panel: null }),
  listTab: (state, action) => ({ ...state, listTab: action.tab }),
  toggleToolbar: (state) => ({ ...withoutPopovers(state), isFolded: !state.isFolded, panel: null }),
  toggleSheet: (state) => ({ ...state, isSheetFolded: !state.isSheetFolded }),
};

export function uiReducer(state, action) {
  if (!Object.hasOwn(transitions, action.type)) {
    throw new Error(`unknown action: ${action.type}`);
  }
  return transitions[action.type](state, action);
}

const isAsk = (comment) => Boolean(comment.sentAt);

export const commentHint = (isPhone) =>
  isPhone ? 'Tap the page to comment' : 'Click anywhere on the page to comment. Esc to stop.';

export const messagesOf = (thread) => [thread, ...thread.replies];

const DELETED_TEXT = 'Message deleted';

export const bodyOf = (comment) => (comment.withdrawn ? DELETED_TEXT : comment.body);

const isMine = (comment, viewer) => (viewer === 'guest' ? comment.mine === true : comment.author === 'user');

export function agentOnThread(thread, agentState) {
  if (thread.status === 'resolved') {
    return null;
  }
  const messages = messagesOf(thread);
  const asks = messages.filter((comment) => isAsk(comment));
  if (asks.length === 0) {
    return null;
  }
  if (asks.some((ask) => ask.status === 'sent')) {
    return 'queued';
  }
  const lastAsk = asks.at(-1);
  if (lastAsk.unansweredAt) {
    return 'noanswer';
  }
  const isAnswered = messages.some((comment) => comment.author === 'agent' && comment.createdAt >= lastAsk.createdAt);
  return !isAnswered && agentState === 'working' ? 'working' : null;
}

const workingOn = (threads, agentState) => threads.filter((thread) => agentOnThread(thread, agentState) === 'working');

const QUEUED_TEXT = {
  working: 'Goes to the agent next',
  listening: 'Going to the agent',
  offline: 'Waits for the agent',
};

const isAgentShownTo = (viewer) => viewer !== 'guest';

export function threadState(thread, { agentState, viewer }) {
  if (thread.status === 'resolved') {
    return { tone: 'muted', text: 'Resolved' };
  }
  switch (isAgentShownTo(viewer) && agentOnThread(thread, agentState)) {
    case 'working': {
      return { tone: 'red', text: 'Agent is on it' };
    }
    case 'queued': {
      return { tone: 'red', text: QUEUED_TEXT[agentState] ?? QUEUED_TEXT.offline };
    }
    case 'noanswer': {
      return { tone: 'muted', text: 'No answer' };
    }
    default: {
      return null;
    }
  }
}

// Where the page placed each thread, what it marks a pin with, and the threads whose spot is on another screen of the
// page, gone from it, or was never saved. This is a page that placed every thread, or wasn't asked yet.
export const NO_SPOTS = {
  points: {},
  marks: new Map(),
  away: new Set(),
  gone: new Set(),
  placeless: new Set(),
  isMoving: false,
};

// What the comment layer says about a spot that isn't as it was when the comment was made. It warns when the spot broke
// or changed, not when it only says where the comment is.
const SPOT_NOTES = {
  placeless: { words: 'Its spot on the page wasn’t saved', isWarning: false },
  gone: { words: 'Can’t find this part on the page anymore', isWarning: true },
  away: { words: 'On another screen of this page', isWarning: false },
  removed: { words: 'This part was removed or moved', isWarning: true },
  changed: { words: 'This part changed since the comment', isWarning: true },
  unsure: {
    words: 'Another copy of this part was added or removed, so it may be about the one beside it',
    isWarning: true,
  },
};
const SPOT_HIDDEN = { words: 'Its spot isn’t on the page now', isWarning: false };

// A comment on the page as a whole has no spot to lose.
const hasSpot = (thread) => Boolean(thread.anchor?.quote || thread.anchor?.selector);

// Why the page gave a thread no pin, by what the page calls it.
const LACKS = ['placeless', 'away', 'gone'];

const spotState = (thread, spots) =>
  hasSpot(thread) ? (LACKS.find((lack) => spots[lack].has(thread.id)) ?? spots.marks.get(thread.id) ?? '') : '';

// What the list says about a comment whose spot isn't as it was when the comment was made.
export const spotChange = (thread, spots) => SPOT_NOTES[spotState(thread, spots)]?.words ?? '';

// The note an open thread has about its spot, if any: how it changed, or that the page can't place it now.
export function spotNote(thread, spots) {
  const isHidden = hasSpot(thread) && spots.points[thread.id] === null;
  return SPOT_NOTES[spotState(thread, spots)] ?? (isHidden ? SPOT_HIDDEN : null);
}

// Whether the agent's turn ended without answering the thread's last ask, so the owner may ask again.
export const isUnanswered = (thread, { agentState, viewer }) =>
  isAgentShownTo(viewer) && agentOnThread(thread, agentState) === 'noanswer';

export function pinTone(thread, { agentState, viewer }) {
  if (thread.status === 'resolved') {
    return 'resolved';
  }
  return isAgentShownTo(viewer) ? (agentOnThread(thread, agentState) ?? '') : '';
}

export function laneGroups(thread) {
  const groups = [];
  for (const comment of messagesOf(thread)) {
    const last = groups.at(-1);
    if (!comment.private) {
      groups.push({ kind: 'message', comment });
    } else if (last?.kind === 'lane') {
      last.comments.push(comment);
    } else {
      groups.push({ kind: 'lane', comments: [comment] });
    }
  }
  return groups;
}

export function typingSpot(thread, { agentState, viewer }) {
  if (!isAgentShownTo(viewer) || agentOnThread(thread, agentState) !== 'working') {
    return null;
  }
  const lastAsk = messagesOf(thread).findLast((comment) => isAsk(comment));
  return { isInLane: lastAsk.private === true, askId: lastAsk.id };
}

export function lastRow(thread, view) {
  const typing = typingSpot(thread, view) === null ? '' : ':typing';
  return `${messagesOf(thread).at(-1).id}${typing}`;
}

export const MODES = {
  reply: {
    icon: 'comment',
    tone: 'ink',
    menu: (word) => word,
    label: (word) => word,
    placeholder: (isNew) => (isNew ? 'Comment for everyone' : 'Reply to everyone'),
    about: 'Everyone on the link sees it. The agent isn’t asked.',
    request: {},
  },
  askall: {
    icon: 'spark',
    tone: 'red',
    menu: () => 'Ask agent',
    label: () => 'Ask agent',
    placeholder: () => 'Ask the agent. Everyone sees it.',
    about: 'Everyone sees your question and the answer.',
    request: { ask: true },
  },
  askme: {
    icon: 'lock',
    tone: 'red',
    menu: () => 'Ask agent privately',
    label: () => 'Ask privately',
    placeholder: () => 'Ask the agent. Only you see this.',
    about: 'Only you and the agent. Others see nothing.',
    request: { ask: true, private: true },
  },
};

export function composerModes(viewer, thread) {
  if (viewer === 'guest') {
    return ['reply'];
  }
  return thread?.private ? ['askme'] : ['reply', 'askall', 'askme'];
}

export function latestAt(thread) {
  let latest = '';
  for (const { createdAt } of messagesOf(thread)) {
    if (createdAt > latest) {
      latest = createdAt;
    }
  }
  return latest;
}

export const isNewSince = (comment, since, viewer) =>
  !comment.withdrawn && !isMine(comment, viewer) && (since === undefined || comment.createdAt > since);

export function isUnread(thread, seen, viewer) {
  return messagesOf(thread).some((comment) => isNewSince(comment, seen[thread.id], viewer));
}

export const seenAll = (threads) => Object.fromEntries(threads.map((thread) => [thread.id, latestAt(thread)]));

export function listOf(numbered, { tab, isNew }) {
  const open = numbered.filter(({ thread }) => thread.status !== 'resolved');
  const resolved = numbered.filter(({ thread }) => thread.status === 'resolved');
  const counts = { open: open.length, resolved: resolved.length, all: numbered.length };
  const items = { open, resolved, all: numbered }[tab] ?? open;
  return {
    counts,
    fresh: items.filter(({ thread }) => isNew(thread)),
    earlier: items.filter(({ thread }) => !isNew(thread)),
  };
}

export function newsOf(numbered, known, viewer) {
  const news = [];
  for (const { thread, number } of numbered) {
    for (const comment of messagesOf(thread)) {
      if (!known.has(comment.id) && !isMine(comment, viewer) && !comment.withdrawn) {
        news.push({ comment, thread, number });
      }
    }
  }
  return news;
}

// A thread that is not published yet is told to nobody else, so it is numbered with the private ones, and the numbers
// of the threads others see are theirs on this side too.
const isShared = (thread) =>
  !thread.isHeld && !thread.private && (!thread.withdrawn || thread.replies.some((reply) => !reply.private));

export function numberThreads(threads) {
  const ordered = [...threads.filter((thread) => isShared(thread)), ...threads.filter((thread) => !isShared(thread))];
  return ordered.map((thread, position) => ({ thread, number: position + 1 }));
}

export function newsText(news, viewer) {
  if (news.length > 1) {
    return `${news.length} new comments`;
  }
  const [{ comment, thread, number }] = news;
  const name = authorLabel(comment, viewer);
  if (comment.author === 'agent') {
    return `Agent answered on ${number}`;
  }
  return comment === thread ? `${name} commented` : `${name} replied on ${number}`;
}

// Where a comment points, as the page is told. The buttons its writer pressed to see its thing are pressed again only for
// the owner's comments and one's own: what others name may be any button of the page.
export function anchorToShow({ anchor, author, mine }) {
  const isPressedAgain = mine === true || author === 'user';
  return isPressedAgain || !anchor ? anchor : { ...anchor, opens: undefined };
}

export function authorLabel(comment, viewer) {
  if (comment.author === 'agent') {
    return 'Agent';
  }
  if (comment.author === 'guest') {
    return comment.mine ? 'You' : comment.guestName || 'Guest';
  }
  return viewer === 'guest' ? 'Owner' : 'You';
}

const everythingIn = (thread) => ({
  remove: messagesOf(thread).map((message) => message.id),
  withdraw: null,
  wholeThread: true,
});

function without(thread, remove) {
  const left = messagesOf(thread).filter((message) => !remove.includes(message.id));
  const isEmptied = remove.includes(thread.id) || (left.length === 1 && thread.withdrawn === true);
  return isEmptied ? everythingIn(thread) : { remove, withdraw: null, wholeThread: false };
}

const answersTo = (thread, id) => thread.replies.filter((reply) => reply.askId === id).map((reply) => reply.id);

function ownerDeletion(thread, comment) {
  const question = messagesOf(thread).find((message) => message.id === comment.askId) ?? comment;
  return without(thread, [question.id, ...answersTo(thread, question.id)]);
}

function guestDeletion(thread, comment) {
  if (comment.mine !== true) {
    return null;
  }
  const isFirst = comment === thread;
  if (comment.withdrawn) {
    return isFirst && thread.replies.length === 0 ? everythingIn(thread) : null;
  }
  const isDependedOn = (isFirst && thread.replies.length > 0) || answersTo(thread, comment.id).length > 0;
  return isDependedOn ? { remove: [], withdraw: comment.id, wholeThread: false } : without(thread, [comment.id]);
}

// Must match internal/store/deletion.go.
export function deletionOf(thread, commentId, viewer) {
  const comment = messagesOf(thread).find((message) => message.id === commentId);
  if (!comment) {
    return null;
  }
  return viewer === 'guest' ? guestDeletion(thread, comment) : ownerDeletion(thread, comment);
}

const DELIVERED_NOTE = 'The agent is working on this. Its answer will be dropped.';
const UNSENT_NOTE = 'It hasn’t reached the agent yet, so it won’t.';

function unansweredNote(thread, gone) {
  const waiting = gone.filter(
    (comment) => isAsk(comment) && !comment.unansweredAt && answersTo(thread, comment.id).length === 0,
  );
  if (waiting.length === 0) {
    return '';
  }
  return waiting.some((comment) => comment.deliveredAt) ? DELIVERED_NOTE : UNSENT_NOTE;
}

function removalWording(gone, plan) {
  if (plan.withdraw !== null) {
    return { text: `Others replied, so it shows as “${DELETED_TEXT}”.`, yes: 'Delete' };
  }
  if (plan.wholeThread) {
    return { text: 'This deletes the whole thread.', yes: 'Delete thread' };
  }
  if (gone.length === 1) {
    return { text: 'Delete this message?', yes: 'Delete' };
  }
  const answers = gone.filter((comment) => comment.author === 'agent').length;
  return {
    text: `This deletes the question and the agent’s ${answers === 1 ? 'answer' : 'answers'}.`,
    yes: gone.length === 2 ? 'Delete both' : 'Delete',
  };
}

export function removalNote(thread, plan) {
  const gone = messagesOf(thread).filter((comment) => plan.remove.includes(comment.id));
  const { text, yes } = removalWording(gone, plan);
  return { text: [text, unansweredNote(thread, gone)].filter(Boolean).join(' '), yes };
}

export const markedBy = (plan) => (plan.withdraw === null ? plan.remove : [plan.withdraw]);

const AGENT_TEXT = { listening: 'Agent is listening', working: 'Agent is working', offline: 'Agent isn’t connected' };

const LOST_TEXT = { stopped: 'fusen isn’t running', updating: 'fusen is updating' };

// The agent state is the server's word, so while the page has lost the server it says so instead.
export function agentStatus(agent, threads, serverLost = null) {
  if (serverLost !== null) {
    return { state: serverLost, isWorking: false, tip: LOST_TEXT[serverLost] };
  }
  const busy = workingOn(threads, agent.state).length;
  const isWorking = agent.state === 'working';
  const name = agent.label ? ` (${agent.label})` : '';
  return {
    state: agent.state,
    isWorking,
    tip:
      isWorking && busy > 0 ? `Agent is working on ${busy}` : `${AGENT_TEXT[agent.state] ?? AGENT_TEXT.offline}${name}`,
  };
}

const BAR_TOOLS = {
  owner: ['share', 'more'],
  phone: ['more'],
  guest: ['more'],
};

export const barTools = (viewer, isFolded) => (isFolded ? [] : BAR_TOOLS[viewer]);

export const isSiteOnBar = (viewer) => viewer === 'guest';

export function menuRows(viewer, { canUpdate = false, hasSite = false }) {
  const rows = [];
  if (viewer === 'owner' && canUpdate) {
    rows.push('update');
  }
  if (viewer === 'guest') {
    rows.push('name');
  }
  rows.push('theme', 'fold');
  if (hasSite && !isSiteOnBar(viewer)) {
    rows.push('website');
  }
  return rows;
}

export function heardVersion(first, heard) {
  const known = first ?? heard;
  return { first: known, isNew: heard !== known };
}

// The one thing to say about updates: that one failed, else that fusen is back as another version, else that it is
// updating, by name in the tab the update was started from. A fusen that didn't come back isn't updating any more: the
// toolbar says that it isn't running.
export function updateNews({ own, isReplaced, serverLost }) {
  if (own?.tone === 'bad') {
    return 'own';
  }
  if (isReplaced && serverLost === null) {
    return 'updated';
  }
  if (serverLost === 'stopped') {
    return null;
  }
  if (own) {
    return 'own';
  }
  return serverLost === 'updating' ? 'updating' : null;
}

export function updateOutcome(update, from) {
  if (update.current !== from) {
    return 'done';
  }
  return update.status?.state === 'failed' ? 'failed' : 'running';
}

const PLACES = {
  laptop: 'On their computer',
  phone: 'On their phone',
  wifi: 'On the wifi link',
  cloudflare: 'On the Cloudflare link',
};

export const personName = (person) => (person.role === 'owner' ? 'Owner' : person.name || 'Guest');

export const placeOf = (person) => PLACES[person.where] ?? '';

export const hereText = (people) =>
  `${people.length + 1} here: you, ${people.map((person) => personName(person)).join(', ')}`;

export const newcomers = (known, now) => now.filter((person) => !known.has(person.key));

export function joinedText(came) {
  const [first, second] = came.map((person) => personName(person));
  if (came.length === 1) {
    return `${first} opened the page`;
  }
  return came.length === 2
    ? `${first} and ${second} opened the page`
    : `${first} and ${came.length - 1} others opened the page`;
}
