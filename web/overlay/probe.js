import {
  anchorFromPoint,
  anchorFromSelection,
  besideText,
  elementOfHit,
  followScroll,
  hitOf,
  lastLineRect,
  placeThreads,
} from './anchors.js';
import {
  changed,
  cleanPicture,
  drift,
  movedSince,
  pictureOf,
  readParts,
  rememberPage,
  takeChanges,
} from './changes.js';
import { isTypingEvent, SHORTCUT_KEYS } from './keys.js';
import { controlOf, openAgain, opensFor, watchOpen } from './opens.js';
import { revealElement } from './reveal.js';
import { FRAME as FRAME_CSS, PAGE as PAGE_CSS } from './styles.js';
import { surfaceColor, themePlan } from './theme.js';
import { allViews, viewFor, viewOf, watchFrames } from './views.js';

const script = document.querySelector('script[data-fusen-probe]');
const PAGE_ID = script.dataset.fusenProbe;
const SHELLS = new Set((script.dataset.fusenShell ?? '').split(' ').filter(Boolean));
const FILE = script.dataset.fusenFile;
// Empty for a page without scripts, and missing from one published by an older fusen.
const WRITTEN = JSON.parse(script.dataset.fusenWritten || '[]');
const SCROLL_KEY = `fusen:scroll:${PAGE_ID}`;
const FLASH_MS = 1200;
const UPDATE_GLOW_MS = 4500;
// The most room the shell may ask for under the page: more than any bar needs.
const MAX_ROOM = 400;

const storage = (() => {
  try {
    return sessionStorage;
  } catch (error) {
    if (error.name !== 'SecurityError') {
      throw error;
    }
    return null;
  }
})();

const state = {
  shellOrigin: null,
  threads: [],
  openId: null,
  mode: 'browse',
  placed: [],
  gone: [],
  // The page's parts as they were when it loaded. Versions are compared by these: what a script or a click changed
  // since then is no edit.
  loaded: { parts: [], places: [] },
  // The parts the page was ever seen changing by itself, by what the file says there.
  moving: new Set(),
  changes: [],
  edited: null,
  position: -1,
  isUpdate: false,
  published: null,
  unpublished: null,
  isScrollQueued: false,
};

function send(type, data = {}) {
  const origins = state.shellOrigin ? [state.shellOrigin] : SHELLS;
  for (const origin of origins) {
    parent.postMessage({ fusen: type, ...data }, origin);
  }
}

// The points of the threads placed, and the ids of those looked for and not placed, so the shell can open them anyway.
// gone are the ones among them whose spot was removed from the page, rather than hidden on it.
function sendPoints() {
  const points = state.placed.map(({ thread, point }) => ({ id: thread.id, x: point.x, y: point.y }));
  const placed = new Set(state.placed.map(({ thread }) => thread.id));
  const missing = state.threads.filter((thread) => !placed.has(thread.id)).map((thread) => thread.id);
  const gone = state.gone.map((thread) => thread.id);
  const reach = document.documentElement.scrollHeight - innerHeight;
  send('points', { points, missing, gone, reach, scroll: { x: scrollX, y: scrollY } });
}

function place() {
  Object.assign(state, placeThreads(state.threads, viewFor));
  sendPoints();
  highlight();
}

function highlight() {
  const marks = new Map();
  for (const { doc } of allViews()) {
    const win = doc.defaultView;
    if (win?.Highlight && win.CSS.highlights) {
      marks.set(doc, { win, others: new win.Highlight(), focused: new win.Highlight() });
    }
  }
  for (const { thread, hit } of state.placed) {
    const mark = hit.range ? marks.get(hit.range.startContainer.ownerDocument) : null;
    if (mark && thread.status !== 'resolved') {
      (thread.id === state.openId ? mark.focused : mark.others).add(hit.range);
    }
  }
  for (const { win, others, focused } of marks.values()) {
    win.CSS.highlights.set('fusen', others);
    win.CSS.highlights.set('fusen-focus', focused);
  }
}

function onScroll() {
  if (state.isScrollQueued) {
    return;
  }
  state.isScrollQueued = true;
  requestAnimationFrame(() => {
    state.isScrollQueued = false;
    const isFollowing = state.placed.some(({ isMoving }) => isMoving);
    if (isFollowing) {
      state.placed = followScroll(state.placed);
      sendPoints();
      return;
    }
    send('scroll', { x: scrollX, y: scrollY });
  });
}

// The browser fires scrollend for a wheel or a finger that stops, even while the page's own smooth scroll goes on. So
// the page has stopped only if the next frame finds it in the same place; if not, another scrollend follows.
function onScrollEnd() {
  const [x, y] = [scrollX, scrollY];
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      if (scrollX === x && scrollY === y) {
        send('scrolled', { x, y });
      }
    }),
  );
}

function onBrowseClick(event) {
  const control = controlOf(event.target);
  if (control) {
    void watchOpen(control);
  }
  send('click');
}

// Only the person's clicks count: a click from script, the page's own or the tab fusen clicks to show
// a comment, must not close the comment it opened or drop a pin.
function onClick(event) {
  if (!event.isTrusted) {
    return;
  }
  if (state.mode !== 'comment') {
    onBrowseClick(event);
    return;
  }
  event.preventDefault();
  event.stopPropagation();
  const view = viewOf(event.currentTarget);
  const offset = view.offset();
  const anchor = { ...anchorFromPoint(event.target, event.clientX, event.clientY, view), ...opensFor(event.target) };
  send('pin', { anchor, x: event.clientX + offset.x + scrollX, y: event.clientY + offset.y + scrollY });
}

function selectionBubble(view) {
  const selection = view.doc.defaultView.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
    return null;
  }
  const quoted = anchorFromSelection(selection, view);
  if (!quoted) {
    return null;
  }
  const anchor = { ...quoted, ...opensFor(selection.getRangeAt(0).startContainer) };
  const offset = view.offset();
  const range = selection.getRangeAt(0);
  const box = range.getBoundingClientRect();
  const x = box.left + box.width / 2 + offset.x + scrollX;
  return { anchor, x, y: box.top + offset.y + scrollY, pin: besideText(lastLineRect(range), offset) };
}

function onMouseUp(event) {
  if (state.mode === 'comment') {
    return;
  }
  const view = viewOf(event.currentTarget);
  setTimeout(() => send('selection', { bubble: selectionBubble(view) }), 0);
}

function onKeyDown(event) {
  const key = event.key.toLowerCase();
  const isPlain = !event.metaKey && !event.ctrlKey && !event.altKey;
  if (isPlain && !event.defaultPrevented && SHORTCUT_KEYS.includes(key) && !isTypingEvent(event)) {
    send('key', { key });
  }
}

const pageSurface = () =>
  surfaceColor([document.body, document.documentElement].map((element) => getComputedStyle(element).backgroundColor));

function applyTheme(isDark) {
  const { invert } = themePlan({ wantsDark: isDark, surface: pageSurface() });
  document.documentElement.toggleAttribute('data-fusen-invert', invert);
  send('theme', { invert });
}

function reportChanges() {
  send('changes', {
    count: state.changes.length,
    position: state.position,
    isUpdate: state.isUpdate,
    unpublished: state.unpublished,
  });
  state.isUpdate = false;
}

function setMarks(elements) {
  for (const element of state.changes) {
    if (!elements.includes(element)) {
      delete element.dataset.fusenChanged;
    }
  }
  for (const element of elements) {
    element.dataset.fusenChanged = '';
  }
  state.changes = elements;
  state.position = Math.min(state.position, elements.length - 1);
}

function glow(elements, attribute, ms) {
  for (const element of elements) {
    element.dataset[attribute] = '';
    setTimeout(() => delete element.dataset[attribute], ms);
  }
}

function refreshChanges() {
  const baseline = state.published ?? state.edited;
  setMarks(baseline ? changed(baseline, state.loaded, state.moving) : []);
  state.unpublished = state.published ? drift(state.published, state.loaded, state.moving) : null;
  reportChanges();
}

function readPage() {
  state.loaded = readParts(document, WRITTEN);
  refreshChanges();
}

function nextChange() {
  if (state.changes.length === 0) {
    return;
  }
  state.position = (state.position + 1) % state.changes.length;
  const element = state.changes[state.position];
  element.scrollIntoView({ behavior: 'smooth', block: 'center' });
  glow([element], 'fusenFlash', FLASH_MS);
  reportChanges();
}

function dismissChanges() {
  state.edited = null;
  state.position = -1;
  refreshChanges();
}

const isMoving = ({ said }) => state.moving.has(said);
const isInFile = ({ said }) => said !== '';

function takePicture(canMove) {
  state.moving = new Set([...state.moving, ...movedSince(state.loaded, document, WRITTEN)]);
  return pictureOf(state.loaded, state.moving, canMove);
}

function learnFrom(picture) {
  state.moving = new Set([...state.moving, ...picture.moving]);
  return picture;
}

function loadAgain({ isEdited }) {
  storage?.setItem(SCROLL_KEY, JSON.stringify([scrollX, scrollY]));
  rememberPage(PAGE_ID, storage, { ...takePicture(isMoving), file: FILE, isEdited });
  location.reload();
}

// The page before the edit it was loaded again for. When fusen was only away, there is one if the file is another now.
function pictureBeforeEdit() {
  const saved = takeChanges(PAGE_ID, storage);
  if (!saved) {
    return null;
  }
  const picture = learnFrom(saved);
  const wasEdited = saved.isEdited || saved.file !== FILE;
  return wasEdited ? picture : null;
}

function restoreScroll() {
  const saved = storage?.getItem(SCROLL_KEY);
  if (!saved) {
    return;
  }
  storage.removeItem(SCROLL_KEY);
  const scrollBack = () => scrollTo(...JSON.parse(saved));
  if (document.readyState === 'complete') {
    scrollBack();
  } else {
    addEventListener('load', scrollBack, { once: true });
  }
}

const isId = (value) => typeof value === 'string' && value.length <= 40;

const handlers = {
  threads({ threads }) {
    if (!Array.isArray(threads)) {
      return;
    }
    state.threads = threads.filter((thread) => isId(thread?.id));
    place();
  },
  open({ id }) {
    state.openId = isId(id) ? id : null;
    highlight();
  },
  // The ways the page itself declares come first, then the controls the person had clicked to see it.
  async show({ id }) {
    const thread = state.threads.find((candidate) => candidate.id === id);
    const hit = thread ? hitOf(thread.anchor, viewFor) : null;
    if (!hit) {
      return;
    }
    revealElement(elementOfHit(hit));
    await openAgain(hit, thread.anchor.opens ?? []);
    place();
  },
  mode({ mode }) {
    state.mode = mode === 'comment' ? 'comment' : 'browse';
    for (const { doc } of allViews()) {
      showMode(doc);
    }
  },
  theme({ isDark }) {
    applyTheme(isDark === true);
  },
  room({ height }) {
    if (Number.isFinite(height) && height >= 0 && height <= MAX_ROOM) {
      document.documentElement.style.setProperty('--fusen-room', `${height}px`);
    }
  },
  clearSelection() {
    for (const { doc } of allViews()) {
      doc.defaultView.getSelection()?.removeAllRanges();
    }
  },
  hello() {
    send('ready', { title: document.title });
    reportChanges();
  },
  reveal({ top }) {
    if (Number.isFinite(top)) {
      scrollTo({ top, behavior: 'smooth' });
    }
  },
  reload: loadAgain,
  nextChange,
  dismissChanges,
  compare({ picture: published }) {
    state.published = published ? learnFrom(cleanPicture(published)) : null;
    refreshChanges();
  },
  remember() {
    // A published version is compared for long, and any part may turn out to change by itself meanwhile.
    send('picture', { picture: takePicture(isInFile) });
  },
  mark({ picture: before }) {
    if (!before) {
      return;
    }
    state.edited = learnFrom(cleanPicture(before));
    state.isUpdate = true;
    state.position = -1;
    refreshChanges();
    glow(changed(state.edited, state.loaded, state.moving), 'fusenUpdated', UPDATE_GLOW_MS);
  },
};

function onMessage(event) {
  if (event.source !== parent || !SHELLS.has(event.origin)) {
    return;
  }
  state.shellOrigin = event.origin;
  const handler = handlers[event.data?.fusen];
  if (typeof handler === 'function' && Object.hasOwn(handlers, event.data.fusen)) {
    handler(event.data);
  }
}

function showMode(doc) {
  if (state.mode === 'comment') {
    doc.documentElement.dataset.fusenMode = 'comment';
  } else {
    delete doc.documentElement.dataset.fusenMode;
  }
}

function listenIn(doc, css) {
  const style = doc.createElement('style');
  style.textContent = css;
  doc.head.append(style);
  showMode(doc);
  doc.addEventListener('click', onClick, { capture: true });
  doc.addEventListener('mouseup', onMouseUp);
  doc.addEventListener('mousedown', () => send('selection', { bubble: null }));
  doc.addEventListener('click', () => requestAnimationFrame(place));
  doc.defaultView.addEventListener('keydown', onKeyDown);
  new ResizeObserver(() => place()).observe(doc.body);
}

function listenInFrame(doc) {
  listenIn(doc, FRAME_CSS);
  doc.defaultView.addEventListener('scroll', place, { passive: true });
  place();
}

function start() {
  listenIn(document, PAGE_CSS);
  watchFrames(listenInFrame);
  addEventListener('message', onMessage);
  addEventListener('scroll', onScroll, { passive: true });
  addEventListener('scrollend', onScrollEnd);
  addEventListener('resize', place);
  addEventListener('load', place);
  // Again once everything is in: some pages draw themselves only then.
  addEventListener('load', readPage);
  addEventListener('pagehide', () => send('leave'));

  restoreScroll();
  send('ready', { title: document.title });
  state.edited = pictureBeforeEdit();
  readPage();
  if (state.edited) {
    glow(changed(state.edited, state.loaded, state.moving), 'fusenFlash', FLASH_MS);
  }
}

start();
