import { anchorFromSelection, textIndex } from './anchors.js';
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
import { followPage } from './follow.js';
import { isTypingEvent, SHORTCUT_KEYS } from './keys.js';
import { controlOf, opensFor, watchOpen } from './opens.js';
import { bringIntoSight } from './sight.js';
import { besideWords, findSpot, sightOf, spotAt } from './spots.js';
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
const UNMARKED = new Set(['resolved', 'draft']);
const REST_FRAMES = 3;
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
  found: [],
  gone: [],
  isContentChanged: false,
  showing: new Set(),
  sent: null,
  rest: null,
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
};

function send(type, data = {}) {
  const origins = state.shellOrigin ? [state.shellOrigin] : SHELLS;
  for (const origin of origins) {
    parent.postMessage({ fusen: type, ...data }, origin);
  }
}

const onPage = ({ x, y }, view) => {
  const offset = view.offset();
  return { x: x + offset.x + scrollX, y: y + offset.y + scrollY };
};

function highlight() {
  const marks = new Map();
  for (const { doc } of allViews()) {
    const win = doc.defaultView;
    if (win?.Highlight && win.CSS.highlights) {
      marks.set(doc, { win, others: new win.Highlight(), focused: new win.Highlight() });
    }
  }
  for (const { thread, hit } of state.found) {
    const mark = hit.range ? marks.get(hit.range.startContainer.ownerDocument) : null;
    if (mark && !UNMARKED.has(thread.status)) {
      (thread.id === state.openId ? mark.focused : mark.others).add(hit.range);
    }
  }
  for (const { win, others, focused } of marks.values()) {
    win.CSS.highlights.set('fusen', others);
    win.CSS.highlights.set('fusen-focus', focused);
  }
}

function findSpots() {
  const indexes = new Map();
  const indexOf = (doc) => indexes.get(doc) ?? indexes.set(doc, textIndex(doc)).get(doc);
  const looked = state.threads.map((thread) => {
    const view = viewFor(thread.anchor?.frame);
    return { thread, view, hit: view ? findSpot(thread.anchor, indexOf(view.doc)) : null };
  });
  state.found = looked.filter(({ hit }) => hit);
  state.gone = looked.filter(({ hit }) => !hit).map(({ thread }) => thread);
  state.isContentChanged = false;
  highlight();
}

function foundSpots() {
  if (state.isContentChanged) {
    findSpots();
  }
  return state.found;
}

const seenPoints = () =>
  foundSpots()
    .filter(({ thread }) => !state.showing.has(thread.id))
    .map(({ thread, view, hit }) => ({ id: thread.id, view, sight: sightOf(hit, thread.anchor) }))
    .filter(({ sight }) => sight.isSeen)
    .map(({ id, view, sight }) => ({ id, ...onPage(sight, view) }));

const isSamePlace = (a, b) => a.x === b.x && a.y === b.y;

function restOf(page, last) {
  const screen = { x: page.x - scrollX, y: page.y - scrollY };
  const isStill = last?.page.id === page.id && (isSamePlace(last.page, page) || isSamePlace(last.screen, screen));
  return { page, screen, frames: isStill ? Math.min(last.frames + 1, REST_FRAMES) : 0 };
}

const subjectOfBox = () => state.threads.find(({ status }) => status === 'draft')?.id ?? state.openId;

function isBoxMoving(seen) {
  const id = subjectOfBox();
  const page = seen.find((point) => point.id === id);
  state.rest = page ? restOf(page, state.rest) : null;
  return id !== null && (state.rest === null || state.rest.frames < REST_FRAMES);
}

function sendPoints() {
  const points = seenPoints();
  const isMoving = isBoxMoving(points);
  const settled = state.threads.filter((thread) => !state.showing.has(thread.id));
  const placed = new Set(points.map(({ id }) => id));
  const missing = settled.filter((thread) => !placed.has(thread.id)).map((thread) => thread.id);
  const gone = state.gone.map((thread) => thread.id);
  const reach = document.documentElement.scrollHeight - innerHeight;
  const places = JSON.stringify({ points, missing, gone, reach, isMoving });
  const scroll = { x: scrollX, y: scrollY };
  if (places !== state.sent?.places) {
    send('points', { points, missing, gone, reach, isMoving, scroll });
  } else if (scroll.x !== state.sent.scroll.x || scroll.y !== state.sent.scroll.y) {
    send('scroll', scroll);
  }
  state.sent = { places, scroll };
  return JSON.stringify([places, state.rest]);
}

const following = followPage({
  measure: sendPoints,
  onContentChanged: () => {
    state.isContentChanged = true;
  },
});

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
  const anchor = { ...spotAt(event.target, event.clientX, event.clientY, view), ...opensFor(event.target) };
  send('pin', { anchor, ...onPage({ x: event.clientX, y: event.clientY }, view) });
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
  const range = selection.getRangeAt(0);
  const anchor = { ...quoted, ...opensFor(range.startContainer) };
  const box = range.getBoundingClientRect();
  const at = onPage({ x: box.left + box.width / 2, y: box.top }, view);
  return { anchor, ...at, pin: onPage(besideWords(range), view) };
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
  const marked = new Set(elements);
  for (const element of state.changes) {
    if (!marked.has(element)) {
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

function addMoving(moving) {
  state.moving = new Set([...state.moving, ...moving]);
}

function takePicture() {
  addMoving(movedSince(state.loaded, document, WRITTEN));
  return pictureOf(state.loaded, state.moving);
}

function learnFrom(picture) {
  addMoving(picture.moving);
  return picture;
}

function loadAgain({ isEdited }) {
  storage?.setItem(SCROLL_KEY, JSON.stringify([scrollX, scrollY]));
  rememberPage(PAGE_ID, storage, { ...takePicture(), file: FILE, isEdited });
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
    state.sent = null;
    findSpots();
    sendPoints();
    following.wake();
  },
  open({ id }) {
    state.openId = isId(id) ? id : null;
    highlight();
    following.wake();
  },
  async show({ id }) {
    const spot = foundSpots().find(({ thread }) => thread.id === id);
    if (!spot || state.showing.has(id) || sightOf(spot.hit, spot.thread.anchor).isSeen) {
      return;
    }
    state.showing.add(id);
    try {
      await bringIntoSight(spot.thread.anchor, spot.view.doc, following.settle);
    } finally {
      state.showing.delete(id);
      following.wake();
    }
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
    send('picture', { picture: takePicture() });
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
  // A page's security policy can refuse a <style>, but never a sheet made by a script it lets run.
  const sheet = new doc.defaultView.CSSStyleSheet();
  sheet.replaceSync(css);
  doc.adoptedStyleSheets.push(sheet);
  showMode(doc);
  doc.addEventListener('click', onClick, { capture: true });
  doc.addEventListener('mouseup', onMouseUp);
  doc.addEventListener('mousedown', () => send('selection', { bubble: null }));
  doc.defaultView.addEventListener('keydown', onKeyDown);
  following.watch(doc);
}

function listenInFrame(doc) {
  listenIn(doc, FRAME_CSS);
  state.isContentChanged = true;
}

function start() {
  listenIn(document, PAGE_CSS);
  watchFrames(listenInFrame);
  addEventListener('message', onMessage);
  addEventListener('scrollend', onScrollEnd);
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
