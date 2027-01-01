import {
  commentedBy,
  pointInGap,
  remember,
  rememberedAfter,
  rememberStood,
  thingFrom,
  writtenPieces,
} from './again.js';
import { anchorFromSelection, elementOfHit, textIndex } from './anchors.js';
import {
  changed,
  cleanPicture,
  drift,
  movedSince,
  pictureOf,
  readParts,
  rememberPage,
  showsIn,
  takeChanges,
  writtenBy,
} from './changes.js';
import { followPage } from './follow.js';
import { isSeenDown } from './geometry.js';
import { isTypingEvent, SHORTCUT_KEYS } from './keys.js';
import { controlOf, opensFor, watchOpen } from './opens.js';
import { areaAround, isChangeDue, linesOf, photoOf, sizesOf } from './photo.js';
import { piecesIfNamed, readingFrom } from './reading.js';
import { bringIntoSight } from './sight.js';
import { besideWords, boxOfThing, findSpot, markOf, saidOf, sightOf, spotAt } from './spots.js';
import { FRAME as FRAME_CSS, MARKS as MARKS_CSS, PAGE as PAGE_CSS, PIN_SIZE } from './styles.js';
import { surfaceColor, themePlan } from './theme.js';
import { allViews, viewFor, viewOf, watchFrames } from './views.js';

const script = document.querySelector('script[data-fusen-probe]');
const PAGE_ID = script.dataset.fusenProbe;
const SHELLS = new Set((script.dataset.fusenShell ?? '').split(' ').filter(Boolean));
const FILE = script.dataset.fusenFile;
// Empty for a page without scripts, and missing from one published by an older fusen.
const WRITTEN = JSON.parse(script.dataset.fusenWritten || '[]');
// The elements the page's file has: all others were added by a script.
const isWritten = writtenBy(document, WRITTEN);
const SCROLL_KEY = `fusen:scroll:${PAGE_ID}`;
const FLASH_MS = 1200;
const UNMARKED = new Set(['resolved', 'draft']);
const REST_FRAMES = 3;
const UPDATE_GLOW_MS = 4500;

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
  // What each pin tells about its thing, and the comments whose thing is on another screen of the page or gone from it.
  marks: {},
  away: [],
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
  // Where the page was when it was loaded again with a pin held, until the threads are heard and it can be looked for.
  left: null,
  isUpdate: false,
  published: null,
  unpublished: null,
  // Settles when the photo being taken is done: photos are taken one at a time, in the order asked.
  taking: null,
};

function addStyle(doc, css) {
  const style = doc.createElement('style');
  style.textContent = css;
  doc.head.append(style);
  return style;
}

const marksStyle = addStyle(document, MARKS_CSS);

function send(type, data = {}) {
  const origins = state.shellOrigin ? [state.shellOrigin] : SHELLS;
  for (const origin of origins) {
    parent.postMessage({ fusen: type, ...data }, origin);
  }
}

// The shell is told which state of the page's source shows, so that it fetches the file of no other than it has to.
const sendReady = () => send('ready', { title: document.title, source: FILE });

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

// What each posted comment's thing is known by while the page stays loaded: its place with the reading it lies in, and
// the element it was last surely seen in. A place taken again goes to the shell to be saved.
const known = new Map();
// The pieces of each reading the shell's threads lie in, by id. An id is made of what the reading holds, so the first
// list heard for it stands for it for good.
const readings = new Map();

const isPosted = (thread) => thread.status !== 'draft' && Boolean(thread.anchor);

// A place that names its file, of the state shown here, lies in what this page's file wrote.
const isOfThisFile = ({ place }) => Boolean(place?.file) && place.source === FILE;

// A comment that is being written has its reading with it: it isn't saved yet. written is what this page's file wrote,
// for the places that name it: they have no pieces where the page's scripts have since rewritten it.
function piecesOf(thread, written) {
  if (thread.status === 'draft') {
    return thread.reading;
  }
  return isOfThisFile(thread) ? piecesIfNamed(written, thread.place.file) : readings.get(thread.place?.reading);
}

const thingOf = (thread, written) => thingFrom(thread.place, piecesOf(thread, written));

// A comment that is being written is known by its thing as it was at the click.
const knownOf = (thread) => known.get(thread.id) ?? thingOf(thread);

function keepReadings(sent) {
  const dropped = readings
    .keys()
    .filter((id) => !Object.hasOwn(sent, id))
    .toArray();
  for (const id of dropped) {
    readings.delete(id);
  }
  for (const [id, pieces] of Object.entries(sent)) {
    if (!readings.has(id)) {
      readings.set(id, pieces);
    }
  }
}

function know(threads) {
  const posted = new Map(threads.filter((thread) => isPosted(thread)).map((thread) => [thread.id, thread]));
  const dropped = known
    .keys()
    .filter((id) => !posted.has(id))
    .toArray();
  for (const id of dropped) {
    known.delete(id);
  }
  const unknown = [...posted].filter(([id]) => !known.has(id));
  const isAnyOfThisFile = unknown.some(([, thread]) => isOfThisFile(thread));
  const written = isAnyOfThisFile ? writtenPieces(textIndex(document), isWritten) : null;
  for (const [id, thread] of unknown) {
    known.set(id, thingOf(thread, written));
  }
}

const remembered = (threads) => threads.map((thread) => knownOf(thread)).filter(({ place }) => place);

// The page as things are looked for on it.
const pageNow = () => ({ file: FILE, isWritten, commented: commentedBy(remembered(state.threads)) });

const findThing = (thread, index, page) => findSpot(thread.anchor, knownOf(thread), index, page);

// A thing that is remembered has no pin where it isn't surely found: it may be on another screen of the page.
const isAway = ({ thread, view }) => Boolean(view) && knownOf(thread).place !== null;

// What a thing is remembered by from now on, taken where it was found.
function rememberedAgain({ thread, hit, index }, thing, page) {
  const sight = sightOf(hit, thread.anchor);
  const next = sight.isDrawn ? remember(hit, sight.held, index, page) : null;
  return next && rememberedAfter(thing, next);
}

// Each place that was taken is told with the others in its reading.
function sendPlaces(taken, source, { isStood }) {
  const byReading = Map.groupBy(taken, ({ next }) => next.pieces);
  for (const [reading, together] of byReading) {
    const memories = Object.fromEntries(together.map(({ id, next }) => [id, next.memory]));
    send('places', { source, reading, memories, isStood });
  }
}

// A thing that is gone is told where it stood, once for each state: a link has neither what the thing was nor the state
// it was seen on.
function learnGaps(found, page) {
  const untold = found
    .map((spot) => ({ spot, thing: known.get(spot.thread.id) }))
    .filter(({ spot: { hit }, thing }) => thing && hit.gap)
    .filter(({ thing: { place } }) => place.source !== page.file && place.stood?.source !== page.file);
  const taken = untold
    .map(({ spot, thing }) => {
      const next = rememberStood(spot.hit, thing.place.memory, spot.index, page);
      return { id: spot.thread.id, thing, next };
    })
    .filter(({ next }) => next);
  for (const { thing } of taken) {
    thing.place = { ...thing.place, stood: { source: page.file } };
  }
  sendPlaces(taken, page.file, { isStood: true });
}

// A memory is of one state of the page's source. Once the source is another, the thing is remembered again where it is
// first surely found. What a click or the page itself changes moves no memory: a pin would wander from one screen to the
// next that looks like it. A comment from before things were remembered is remembered where it is first found.
function learn(found, page) {
  const sure = found
    .map((spot) => ({ spot, thing: known.get(spot.thread.id) }))
    .filter(({ spot: { hit }, thing }) => thing && !hit.gap && (hit.isSure || !thing.place));
  for (const { spot, thing } of sure) {
    thing.element = elementOfHit(spot.hit);
  }
  const retaken = sure
    .filter(({ thing }) => thing.place?.source !== page.file)
    .map(({ spot, thing }) => ({ id: spot.thread.id, thing, next: rememberedAgain(spot, thing, page) }))
    .filter(({ next }) => next);
  for (const { thing, next } of retaken) {
    thing.place = { source: next.source, memory: next.memory };
    thing.old = readingFrom(next.pieces);
  }
  sendPlaces(retaken, page.file, { isStood: false });
}

function findSpots() {
  const page = pageNow();
  const indexes = new Map();
  const indexOf = (doc) => indexes.get(doc) ?? indexes.set(doc, textIndex(doc)).get(doc);
  const looked = state.threads.map((thread) => {
    const view = viewFor(thread.anchor?.frame);
    const index = view ? indexOf(view.doc) : null;
    return { thread, view, index, hit: view ? findThing(thread, index, page) : null };
  });
  state.found = looked.filter(({ hit }) => hit);
  learn(state.found, page);
  learnGaps(state.found, page);
  const marks = state.found
    .filter(({ thread }) => isPosted(thread))
    .map(({ thread, hit }) => [thread.id, markOf(hit, thread.anchor)]);
  state.marks = Object.fromEntries(marks.filter(([, mark]) => mark !== ''));
  const lost = looked.filter(({ hit }) => !hit);
  state.away = lost.filter((spot) => isAway(spot)).map(({ thread }) => thread.id);
  state.gone = lost.filter((spot) => !isAway(spot)).map(({ thread }) => thread);
  state.isContentChanged = false;
  highlight();
}

function foundSpots() {
  if (state.isContentChanged) {
    findSpots();
  }
  return state.found;
}

// A pin is drawn to the right of its point, so one at the window's edge moves in to be seen whole.
function insideWindow({ x, y }) {
  const edge = scrollX + document.documentElement.clientWidth;
  return { x: x <= edge ? Math.min(x, edge - PIN_SIZE) : x, y };
}

const seenPoints = () =>
  foundSpots()
    .filter(({ thread }) => !state.showing.has(thread.id))
    .map(({ thread, view, hit }) => ({ id: thread.id, view, sight: sightOf(hit, thread.anchor) }))
    .filter(({ sight }) => sight.isSeen)
    .map(({ id, view, sight }) => ({ id, ...insideWindow(onPage(sight, view)) }));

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
  const { marks, away } = state;
  const places = JSON.stringify({ points, missing, gone, reach, isMoving, marks, away });
  const scroll = { x: scrollX, y: scrollY };
  if (places !== state.sent?.places) {
    send('points', { points, missing, gone, reach, isMoving, scroll, marks, away });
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

// A comment remembers its thing as it was at the click.
function rememberedAt(hit, point, view) {
  const next = remember(hit, point, textIndex(view.doc), pageNow());
  return next ? { place: { source: next.source, memory: next.memory }, reading: next.pieces } : {};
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
  const point = { x: event.clientX, y: event.clientY };
  const anchor = { ...spotAt(event.target, point.x, point.y, view), ...opensFor(event.target) };
  send('pin', { anchor, ...rememberedAt({ element: event.target }, point, view), ...onPage(point, view) });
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
  const taken = rememberedAt({ range }, besideWords(range).held, view);
  const box = range.getBoundingClientRect();
  const at = onPage({ x: box.left + box.width / 2, y: box.top }, view);
  return { anchor, ...taken, ...at, pin: onPage(besideWords(range), view) };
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

// The pin of the comment whose box is open, if it is seen in the window, and how far down the page it is.
function heldPin() {
  const id = subjectOfBox();
  const pin = seenPoints().find((point) => point.id === id);
  return pin && isSeenDown(pin, scrollY, scrollY + innerHeight) ? { id, down: pin.y } : null;
}

// The scroll as it was, moved by as far as the held pin moved down the page, so that pin stands where it stood in the
// window. A pin that isn't found holds nothing.
function scrollBack([x, y, held]) {
  const pin = held && seenPoints().find((point) => point.id === held.id);
  scrollTo(x, pin ? y + pin.y - held.down : y);
}

function loadAgain({ isEdited }) {
  // An array with the held pin third: after an update, one version of fusen reads what the other saved.
  storage?.setItem(SCROLL_KEY, JSON.stringify([scrollX, scrollY, heldPin()]));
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
  const left = JSON.parse(saved);
  state.left = left[2] ? left : null;
  // The pin may be found before everything is in or after, so the page is scrolled back at both moments.
  if (document.readyState === 'complete') {
    scrollBack(left);
  } else {
    addEventListener('load', () => scrollBack(left), { once: true });
  }
}

const isId = (value) => typeof value === 'string' && value.length <= 40;

// The element that stands for a thing in a copy of the page: the thing itself, what its words or its gap lie in, or the
// frame of the framed page it is in.
function paintedFor(hit, view) {
  if (view.doc !== document) {
    return { element: view.doc.defaultView.frameElement, isThing: false };
  }
  if (hit.gap) {
    return { element: pointInGap(hit).frame, isThing: false };
  }
  return { element: elementOfHit(hit), isThing: !hit.range };
}

// The key of what the commented thing itself shows in the area, which is given in the page's coordinates and the thing's
// may be a frame's. A thing that is gone shows nothing.
function shownBy(hit, view, area) {
  if (hit.gap) {
    return '';
  }
  const offset = view.offset();
  const inView = { ...area, x: area.x - offset.x, y: area.y - offset.y };
  return showsIn(document, WRITTEN, { thing: elementOfHit(hit), area: inView }, state.moving);
}

// A thing can be photographed where its pin is: found on this screen of the page and not cut away. Then the page also
// tells what it sees of it. A change is of the state of the page it was asked for (source), and is photographed only when
// it is due.
async function photograph(asked) {
  const { id, after, source } = asked;
  const isOfAnotherState = after !== undefined && source !== FILE;
  const spot = foundSpots().find(({ thread }) => thread.id === id);
  const sight = spot ? sightOf(spot.hit, spot.thread.anchor) : null;
  if (isOfAnotherState || !sight?.isSeen) {
    return { photo: null };
  }
  const { hit, view } = spot;
  const placed = (box) => ({ ...onPage(box, view), width: box.width, height: box.height });
  const isWords = Boolean(hit.range) && !hit.gap;
  const lines = isWords ? linesOf([...hit.range.getClientRects()]).map((line) => placed(line)) : null;
  const boxes = { thing: placed(boxOfThing(hit)), ...(lines && { lines }) };
  const pin = onPage(sight.held, view);
  const area = areaAround(boxes.thing, pin, sizesOf(document));
  addMoving(movedSince(state.loaded, document, WRITTEN));
  const seen = { shows: shownBy(hit, view, area), window: `${innerWidth}x${innerHeight}`, source: FILE };
  const told = { isGap: Boolean(hit.gap), says: saidOf(hit), source: FILE };
  if (after !== undefined && !isChangeDue(asked, { ...told, ...seen, isSure: hit.isSure })) {
    return { seen, photo: null };
  }
  const photo = await photoOf({ ...paintedFor(hit, view), area, pin, boxes, marks: marksStyle });
  return { seen, photo: photo && { ...photo, ...told, shows: seen.shows } };
}

// A photo that fails is told to the shell, and the next one is taken all the same.
async function answerPhoto(before, asked) {
  await before;
  const { id, ask } = asked;
  try {
    send('photo', { id, ask, ...(await photograph(asked)) });
  } catch (error) {
    send('photo', { id, ask, photo: null, problem: error.message });
  }
}

async function whenDrawable() {
  if (document.readyState !== 'complete') {
    await new Promise((resolve) => {
      addEventListener('load', resolve, { once: true });
    });
  }
  await document.fonts.ready;
}

const handlers = {
  // A thing is known from the first list that names it, so a list made for another state of the page is not taken.
  threads({ source, threads, readings: sent }) {
    if (source !== (FILE ?? null) || !Array.isArray(threads)) {
      return;
    }
    keepReadings(sent);
    state.threads = threads.filter((thread) => isId(thread?.id));
    know(state.threads);
    state.sent = null;
    findSpots();
    // Before the points go out, so the shell hears no view that is about to change.
    if (state.left) {
      scrollBack(state.left);
      state.left = null;
    }
    sendPoints();
    following.wake();
  },
  open({ id }) {
    state.openId = isId(id) ? id : null;
    highlight();
    following.wake();
  },
  async show({ id }) {
    const thread = state.threads.find((one) => one.id === id);
    const view = viewFor(thread?.anchor?.frame);
    if (!view || !thread?.anchor || state.showing.has(id)) {
      return;
    }
    const spot = foundSpots().find((found) => found.thread === thread);
    if (spot && sightOf(spot.hit, thread.anchor).isSeen) {
      return;
    }
    state.showing.add(id);
    try {
      await bringIntoSight(thread.anchor, view.doc, (index) => findThing(thread, index, pageNow()), following.settle);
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
    // What is docked is never higher than the window.
    if (Number.isFinite(height) && height >= 0 && height <= innerHeight) {
      document.documentElement.style.setProperty('--fusen-room', `${height}px`);
    }
  },
  clearSelection() {
    for (const { doc } of allViews()) {
      doc.defaultView.getSelection()?.removeAllRanges();
    }
  },
  hello() {
    sendReady();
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
  photo(asked) {
    if (isId(asked.id)) {
      state.taking = answerPhoto(state.taking, asked);
    }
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
  addStyle(doc, css);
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
  state.taking = whenDrawable();
  addEventListener('pagehide', () => send('leave'));

  restoreScroll();
  sendReady();
  state.edited = pictureBeforeEdit();
  readPage();
  if (state.edited) {
    glow(changed(state.edited, state.loaded, state.moving), 'fusenFlash', FLASH_MS);
  }
}

start();
