import {
  html,
  render,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from '/_fusen/vendor/htm-preact.js';
import { IS_GUEST, IS_ON_LINK, IS_PHONE } from './api.js';
import { SelectionBubble } from './components.js';
import { Controls, OwnerControls } from './controls.js';
import { useFrame } from './frame.js';
import { fanOut, keepClear, roomForBar, roomUnder } from './geometry.js';
import { attachShell, mountPoint } from './host.js';
import { useIsPhone, usePageActions, usePageData, useShortcuts, useTheme, useVisibleLayer } from './hooks.js';
import { changesOf } from './photos.js';
import { readingIdOf, useReadings } from './readings.js';
import { BigView } from './shot.js';
import { anchorToShow, draftIdOf, initialUi, numberThreads, spotNote, uiReducer } from './state.js';
import { useBarSpot, useGuestName, useRememberFold, useSeen, withRememberedFold } from './storage.js';
import { ComposerPop, Pin, roomFor, ThreadPop } from './thread.js';
import { useNews, usePeopleNews, useStartHint, useToast } from './toasts.js';
import { useServerVersion } from './update.js';
import { NOBODY, placeAt, plural } from './util.js';

function viewerKind() {
  if (IS_GUEST) {
    return 'guest';
  }
  return IS_PHONE ? 'phone' : 'owner';
}

const VIEWER = viewerKind();
const FLASH_MS = 2300;
const PIN_MARGIN = 48;
const OFFLINE_ASK = 'Saved. It goes to the agent once one is listening.';

// The probe gets the pieces by an id it does not look into.
const forProbe = (thread, places) => {
  const { id, status } = thread;
  const place = places[id] && { ...places[id], reading: readingIdOf(places[id]) };
  return { id, anchor: anchorToShow(thread), status, place };
};

function usePins({ numbered, places, published, ui, frame, flash }) {
  const { post, isReady } = frame;
  const { points } = frame.spots;
  const draftId = draftIdOf(ui);
  const { anchor: draftAnchor, place: draftPlace, reading: draftReading } = ui.composer ?? {};
  const shown = useMemo(
    () => numbered.filter(({ thread }) => thread.status !== 'resolved' || thread.id === ui.openId),
    [numbered, ui.openId],
  );
  const named = useMemo(() => shown.map(({ thread }) => places[thread.id]).filter(Boolean), [shown, places]);
  const readings = useReadings(named, frame.source, flash);
  const { pageLoad } = frame;
  // Each time the page has loaded it is told of the threads anew: what it was told before may be of another state. The
  // message says which state it was made for, as the frame may hold another page before this tab has heard of it.
  useEffect(() => {
    if (!isReady || !readings) {
      return;
    }
    const draft = draftId
      ? [{ id: draftId, anchor: draftAnchor, status: 'draft', place: draftPlace, reading: draftReading }]
      : [];
    post('threads', {
      source: frame.source,
      threads: [...shown.map(({ thread }) => forProbe(thread, places)), ...draft],
      readings,
    });
  }, [shown, places, readings, frame.source, draftId, draftAnchor, draftPlace, draftReading, isReady, pageLoad, post]);
  useAsking({ frame, shown, readings, published });
  if (!isReady) {
    return [];
  }
  const placed = shown.filter(({ thread }) => points[thread.id]);
  const spots = fanOut(placed.map(({ thread }) => points[thread.id]));
  return placed.map((pin, index) => ({ ...pin, point: spots[index] }));
}

// useAsking asks the page for the photos this tab wants, once it has been told about their threads. On a link that is
// only the first photo of a thread the tab posted itself: changes are photographed on the owner's laptop alone.
function useAsking({ frame, shown, readings, published }) {
  const { post, photos, isReady, pageLoad } = frame;
  useEffect(() => {
    if (!isReady || !readings) {
      return;
    }
    const threads = shown.map(({ thread }) => thread);
    const requests = photos.requests(threads, pageLoad, { source: IS_ON_LINK ? null : frame.source, published });
    for (const request of requests) {
      post('photo', request);
    }
  }, [shown, readings, published, isReady, pageLoad, frame.source, photos, post]);
}

// useReveal scrolls the page to the pin of a thread, or of a comment being written (which has no id), if it's out of view.
function useReveal(frame, clear) {
  const { scroll, scrollFor } = frame;
  return useCallback(
    (id, y) => {
      const top = y - scroll.current.y;
      if (top < clear.top + PIN_MARGIN || top > innerHeight - clear.bottom - PIN_MARGIN) {
        scrollFor(id, y - (clear.top + (innerHeight - clear.top - clear.bottom) / 2));
      }
    },
    [scroll, scrollFor, clear],
  );
}

// The page is sent on its way before the thread's card is drawn, so the card is never seen where the page was.
function useGotoFlash({ ui, dispatch, pins, reveal, post }) {
  const revealed = useRef(null);
  const target = pins.find(({ thread }) => thread.id === ui.flashId);
  useLayoutEffect(() => {
    if (ui.flashId !== null) {
      post('show', { id: ui.flashId });
    }
  }, [ui.flashId, post]);
  useLayoutEffect(() => {
    if (ui.flashId === null) {
      revealed.current = null;
    } else if (target && revealed.current !== ui.flashId) {
      revealed.current = ui.flashId;
      reveal(ui.flashId, target.point.y);
    }
  }, [target, ui.flashId, reveal]);
  useEffect(() => {
    const timer = setTimeout(() => dispatch({ type: 'flashed' }), FLASH_MS);
    return () => clearTimeout(timer);
  }, [ui.flashId, dispatch]);
}

function useUpdateNews(changes, notify, post) {
  useEffect(() => {
    if (!changes.isUpdate) {
      return;
    }
    const who = VIEWER === 'phone' ? 'You published a new version' : 'The owner updated the page';
    const parts = changes.count > 0 ? ` · ${plural(changes.count, 'part')} changed` : '';
    notify({
      text: `${who}${parts}`,
      who: { author: 'user', name: VIEWER === 'phone' ? 'You' : 'Owner' },
      action: changes.count > 0 ? { label: 'Show', run: () => post('nextChange') } : undefined,
    });
  }, [changes, notify, post]);
}

function useRevealOnPhone(isPhone, id, y, reveal) {
  useEffect(() => {
    if (isPhone && y !== undefined) {
      reveal(id, y);
    }
  }, [isPhone, id, y, reveal]);
}

// openOf is the open thread beside its pin, or, when the page has no place for it, with no point: it opens all the same,
// and moves to its pin if its spot comes back. The page has none for a thread it looked for and couldn't place.
function openOf({ pins, numbered, openId, points }) {
  const pinned = pins.find(({ thread }) => thread.id === openId);
  if (pinned) {
    return pinned;
  }
  const unplaced = numbered.find(({ thread }) => thread.id === openId);
  return unplaced && points[openId] === null ? { ...unplaced, point: null } : undefined;
}

// viewFor is the view a card is placed for: where the page is, or where it will be while it's on its way to the open thread.
const viewFor = (openId, { landing, scroll }) => (landing?.id === openId ? landing : scroll.current);

function PinLayer({ app, pins, clear, reveal }) {
  const { ui, dispatch, frame, look, actions, guest, isPhone, isUnread, numbered } = app;
  const open = openOf({ pins, numbered, openId: ui.openId, points: frame.spots.points });
  useRevealOnPhone(isPhone, ui.openId, open?.point?.y ?? ui.composer?.y, reveal);
  const scroll = viewFor(ui.openId, frame);
  const close = () => dispatch({ type: 'closePopovers' });
  const onComment = () => {
    const { anchor, place, reading, pin } = ui.bubble;
    dispatch({ type: 'comment', composer: { anchor, place, reading, ...pin } });
  };
  return html`
    <div class="pins">
      <div class="scroller" ref=${frame.scrollerRef}>
        ${pins.map(
          ({
            thread,
            number,
            point,
          }) => html`<${Pin} key=${thread.id} thread=${thread} number=${number} point=${point} look=${look} mark=${frame.spots.marks.get(thread.id) ?? ''}
            isOpen=${thread.id === ui.openId} isUnread=${isUnread(thread)} isFlashing=${thread.id === ui.flashId}
            onFocus=${() => reveal(thread.id, point.y)} onClick=${() => dispatch({ type: 'togglePopover', id: thread.id })} />`,
        )}
        ${
          open &&
          !isPhone &&
          html`<${ThreadPop} key=${open.thread.id} thread=${open.thread} number=${open.number} point=${open.point} isMoving=${frame.spots.isMoving}
            scroll=${scroll} clear=${clear} look=${look} guest=${guest} actions=${actions}
            spotNote=${spotNote(open.thread, frame.spots)} onClose=${close} />`
        }
        ${ui.composer && isPhone && html`<div class="pin draft" style=${placeAt(ui.composer.x, ui.composer.y)}>+</div>`}
        ${
          ui.composer &&
          !isPhone &&
          html`<${ComposerPop} composer=${ui.composer} isMoving=${frame.spots.isMoving} scroll=${scroll} clear=${clear} look=${look} guest=${guest}
            onPost=${(text, mode, name) => actions.post(text, ui.composer, name, mode)} onCancel=${close} />`
        }
        ${ui.bubble && html`<${SelectionBubble} bubble=${ui.bubble} room=${roomFor(scroll, clear)} onComment=${onComment} />`}
      </div>
    </div>
  `;
}

function BigViewLayer({ app }) {
  const { ui, dispatch, numbered, look } = app;
  const open = numbered.find(({ thread }) => thread.id === ui.openId);
  const changes = open ? changesOf(open.thread).changes : [];
  if (ui.bigChange === null || changes.length === 0) {
    return null;
  }
  return html`<${BigView} thread=${open.thread} number=${open.number} changes=${changes} viewer=${look.viewer}
    picked=${Math.min(ui.bigChange, changes.length)} onPick=${(change) => dispatch({ type: 'viewBig', change })}
    onClose=${() => dispatch({ type: 'closeBig' })} />`;
}

function useActions({ data, dispatch, toaster, clearSelection, frame }) {
  const agentNow = useRef(data.agent.state);
  agentNow.current = data.agent.state;
  const onAsked = useCallback(() => {
    if (agentNow.current === 'offline') {
      toaster.flash(OFFLINE_ASK);
    }
  }, [toaster]);
  return usePageActions({
    reload: data.reload,
    dispatch,
    flash: toaster.flash,
    clearSelection,
    onAsked,
    onPosted: frame.photos.want,
    copy: data.version,
    source: frame.source,
  });
}

// The text selected in the page is let go when a thread or a panel opens, like its Comment bubble. Text selected after
// that stays.
function useClearSelection({ openId, panel }, post) {
  const clearSelection = useCallback(() => post('clearSelection'), [post]);
  useEffect(() => {
    if (openId !== null || panel !== null) {
      clearSelection();
    }
  }, [openId, panel, clearSelection]);
  return clearSelection;
}

function useLook(data, seen) {
  return useMemo(
    () => ({ viewer: VIEWER, agentState: data.agent.state, lastSeenOf: seen.lastSeenOf }),
    [data.agent.state, seen.lastSeenOf],
  );
}

const startUi = (ui) => ({ ...withRememberedFold(ui), hasPages: VIEWER === 'owner' });

function useBase() {
  const [ui, dispatch] = useReducer(uiReducer, initialUi, startUi);
  const toaster = useToast();
  const frame = useFrame(dispatch, toaster.flash);
  const { showNewVersion, showEdit, catchUp } = frame;
  const onNewVersion = IS_ON_LINK ? showNewVersion : showEdit;
  const guestName = useGuestName();
  const serverVersion = useServerVersion();
  const data = usePageData({
    onNewVersion,
    onServerBack: catchUp,
    onServerVersion: serverVersion.hear,
    flash: toaster.flash,
    name: IS_GUEST ? guestName.name : '',
  });
  useRememberFold(ui.isFolded);
  const clearSelection = useClearSelection(ui, frame.post);
  const actions = useActions({ data, dispatch, toaster, clearSelection, frame });
  const theme = useTheme(frame.post);
  const isPhone = useIsPhone();
  return { ui, dispatch, frame, toaster, data, guestName, actions, theme, isPhone, serverVersion };
}

function App() {
  const base = useBase();
  const { ui, dispatch, frame, toaster, data, guestName } = base;
  const { threads, page } = data;
  const layer = useVisibleLayer();
  const [spot, keepSpot] = useBarSpot();
  const [box, setBox] = useState(null);
  const clear = useMemo(() => keepClear(box, { width: innerWidth, height: innerHeight }), [box]);
  const room = roomForBar(box, { width: innerWidth, height: innerHeight });
  const numbered = useMemo(() => numberThreads(threads), [threads]);
  const isLoaded = page !== null;
  const openThread = threads.find((thread) => thread.id === ui.openId);
  const seen = useSeen({ threads, viewer: VIEWER, isLoaded, openThread });
  const onShow = useCallback((id) => dispatch({ type: 'goto', id }), []);
  const isHeld = ui.openId !== null || ui.composer !== null;
  useNews({ numbered, viewer: VIEWER, isLoaded, openId: ui.openId, isHeld }, toaster.notify, onShow);
  usePeopleNews({ people: data.people ?? NOBODY, isLoaded, isHeld }, toaster);
  useUpdateNews(frame.changes, toaster.notify, frame.post);
  useShortcuts(dispatch);
  useStartHint({ isLoaded, hasThreads: threads.length > 0 }, toaster.flash);
  useEffect(() => frame.post('mode', { mode: ui.mode }), [ui.mode, frame.post]);
  useEffect(() => frame.post('open', { id: ui.openId }), [ui.openId, frame.post]);
  const pageRoom = roomUnder(box);
  // In a layout effect, which runs before every other effect of the same render: the page has the room before it is
  // asked to scroll into it.
  useLayoutEffect(() => frame.post('room', { height: pageRoom }), [pageRoom, frame.post]);
  const { places, published } = data;
  const pins = usePins({ numbered, places, published, ui, frame, flash: toaster.flash });
  const reveal = useReveal(frame, clear);
  useGotoFlash({ ui, dispatch, pins, reveal, post: frame.post });
  const look = useLook(data, seen);
  const guest = IS_GUEST ? guestName : undefined;
  const app = {
    ...base,
    viewer: VIEWER,
    guest,
    look,
    numbered,
    isUnread: seen.isUnread,
    spot,
    keepSpot,
    onBox: setBox,
    room,
  };
  const Shell = VIEWER === 'owner' ? OwnerControls : Controls;
  return html`
    <${PinLayer} app=${app} pins=${pins} clear=${clear} reveal=${reveal} />
    <div class="layer" ref=${layer}>
      <${Shell} app=${app} />
      <${BigViewLayer} app=${app} />
      ${
        frame.isAway &&
        html`<button class="away" style=${`top:${clear.top + 8}px`} onClick=${frame.goBack}>This isn't the page under review <u>Back to it</u></button>`
      }
    </div>
  `;
}

attachShell();
render(html`<${App} />`, mountPoint);
