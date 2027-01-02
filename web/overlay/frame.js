import { useCallback, useEffect, useRef, useState } from '/_fusen/vendor/htm-preact.js';
import { commentUrl, FRAME_ORIGIN, IS_ON_LINK, PAGE_API, request, STALE, TAKEN } from './api.js';
import { cleanPicture } from './changes.js';
import {
  cleanAnchor,
  cleanBubble,
  cleanChanges,
  cleanIds,
  cleanMarks,
  cleanPhoto,
  cleanPlaces,
  cleanPoints,
  cleanRemembered,
  distance,
  point,
  text,
} from './clean.js';
import { clamp } from './geometry.js';
import { SHORTCUT_KEYS } from './keys.js';
import { photoBook } from './photos.js';
import { travellingFor } from './sources.js';
import { NO_SPOTS } from './state.js';
import { DARKEN } from './styles.js';
import { ERROR_TOAST_MS } from './util.js';

const frameElement = document.querySelector('#fusen-page');

const target = FRAME_ORIGIN === 'null' ? '*' : FRAME_ORIGIN;

const PROBE_PATIENCE_MS = 1500;
const REMEMBER_PATIENCE_MS = 400;

const STATE_MESSAGES = new Set(['open', 'mode', 'theme', 'compare', 'room']);

const NO_CHANGES = { count: 0, position: -1, isUpdate: false, unpublished: null };

const tell = (type, data = {}) => frameElement.contentWindow?.postMessage({ fusen: type, ...data }, target);

// Replaces what the frame shows. Setting its src would add a step to the browser's history, which Back then undoes.
const loadAfresh = () => frameElement.contentWindow.location.replace(frameElement.src);

// Only the owner's laptop tab saves the places the page takes again. fusen refuses those taken on a file that has changed
// since: the page is then loaded again, and takes them anew. Places in a reading too long to save stay as they were.
async function keepPlaces(places, flash) {
  if (IS_ON_LINK || !places) {
    return;
  }
  try {
    const { source, reading, memories, isStood } = places;
    const content = await travellingFor(source, reading);
    if (!content) {
      return;
    }
    await request('PUT', `${PAGE_API}/places`, { source, memories, isStood, ...content });
  } catch (error) {
    if (error.code === STALE) {
      return;
    }
    flash(`Couldn't save where the pins are: ${error.message}`, ERROR_TOAST_MS);
  }
}

const base64Of = async (blob) => {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return btoa(Array.from(bytes, (byte) => String.fromCodePoint(byte)).join(''));
};

// A thread's first photo goes on its first message, and each later one into its list of changes.
function savePhoto({ id, after }, photo) {
  return after
    ? request('POST', `${commentUrl(id)}/changes`, { ...photo, after })
    : request('PUT', `${commentUrl(id)}/photo`, photo);
}

// Saves the photo the page took, if this tab asked for it: the page's own scripts can post messages too.
async function keepPhoto(message, { photos, flash }) {
  const asked = photos.answered(message.ask);
  if (!asked) {
    return;
  }
  const problem = text(message.problem, 200);
  if (problem !== undefined) {
    flash(`Couldn't take the photo: ${problem}`, ERROR_TOAST_MS);
  }
  const photo = cleanPhoto(message.photo);
  if (!photo) {
    return;
  }
  try {
    const image = await base64Of(photo.image);
    await savePhoto(asked, { ...photo, image });
  } catch (error) {
    if (error.code === TAKEN) {
      return;
    }
    flash(`Couldn't save the photo: ${error.message}`, ERROR_TOAST_MS);
  }
}

const heard = (shell) => ({
  ready: (message) => {
    shell.become('ready', { source: text(message.source, 64), load: text(message.load, 64) });
    const title = text(message.title, 200);
    if (title) {
      document.title = `${title} · fusen`;
    }
    shell.replay();
  },
  leave: () => shell.become('loading'),
  points: (message) => {
    const points = cleanPoints(message.points, message.missing);
    shell.setSpots({
      points,
      marks: cleanMarks(message.marks),
      away: cleanIds(message.away),
      gone: cleanIds(message.gone),
      placeless: cleanIds(message.placeless),
      isMoving: message.isMoving === true,
    });
    shell.dispatch({ type: 'draftPlaced', points });
    shell.setReach(distance(message.reach));
    shell.moveTo(point(message.scroll));
  },
  scroll: (message) => shell.moveTo(point(message)),
  scrolled: (message) => {
    shell.moveTo(point(message));
    shell.land();
  },
  pin: (message) => {
    const at = point(message);
    if (!at) {
      return;
    }
    const composer = { anchor: cleanAnchor(message.anchor), ...cleanRemembered(message), ...at };
    shell.dispatch({ type: 'pin', composer });
  },
  selection: (message) => shell.dispatch({ type: 'selection', bubble: cleanBubble(message.bubble) }),
  click: () => shell.dispatch({ type: 'pageClick' }),
  key: (message) => {
    if (SHORTCUT_KEYS.includes(message.key)) {
      shell.dispatch({ type: 'key', key: message.key });
    }
  },
  theme: (message) => {
    frameElement.style.filter = message.invert === true ? DARKEN : '';
  },
  changes: (message) => shell.setChanges(cleanChanges(message)),
  picture: (message) => shell.onPicture(cleanPicture(message.picture)),
  places: (message) => void keepPlaces(cleanPlaces(message), shell.flash),
  photo: (message) => void keepPhoto(message, shell),
});

function listen(handlers) {
  const onMessage = (event) => {
    if (event.source !== frameElement.contentWindow || event.origin !== FRAME_ORIGIN) {
      return;
    }
    const type = event.data?.fusen;
    if (typeof type === 'string' && Object.hasOwn(handlers, type)) {
      handlers[type](event.data);
    }
  };
  addEventListener('message', onMessage);
  return () => removeEventListener('message', onMessage);
}

function greet(wasAnswered, onQuiet) {
  let check;
  const hello = () => {
    wasAnswered.current = false;
    tell('hello');
  };
  const onLoad = () => {
    hello();
    clearTimeout(check);
    check = setTimeout(() => {
      if (!wasAnswered.current) {
        onQuiet();
      }
    }, PROBE_PATIENCE_MS);
  };
  hello();
  frameElement.addEventListener('load', onLoad);
  return () => {
    clearTimeout(check);
    frameElement.removeEventListener('load', onLoad);
  };
}

// useScroller follows the page's scroll. landing is the view the page is on its way to for a thread, until it stops:
// a card that opens on the way is placed for that view, and so arrives beside its pin.
function useScroller() {
  const scroller = useRef(null);
  const scroll = useRef({ x: 0, y: 0 });
  const reach = useRef(0);
  const [landing, setLanding] = useState(null);
  const moveTo = useCallback((at) => {
    if (!at) {
      return;
    }
    scroll.current = at;
    if (scroller.current) {
      scroller.current.style.transform = `translate(${-at.x}px, ${-at.y}px)`;
    }
  }, []);
  const scrollerRef = useCallback(
    (element) => {
      scroller.current = element;
      moveTo(scroll.current);
    },
    [moveTo],
  );
  const setReach = useCallback((furthest) => {
    reach.current = furthest;
  }, []);
  const land = useCallback(() => setLanding(null), []);
  const scrollFor = useCallback((id, top) => {
    setLanding({ id, x: scroll.current.x, y: clamp(top, 0, reach.current) });
    tell('reveal', { top });
  }, []);
  return { scroll, scrollerRef, landing, moveTo, setReach, land, scrollFor };
}

function replayTo(sent, toMark) {
  for (const [type, data] of sent) {
    tell(type, data);
  }
  const picture = toMark.current;
  if (!picture) {
    return;
  }
  toMark.current = null;
  tell('mark', { picture });
}

function usePicture(isReadyNow) {
  const waiting = useRef([]);
  const onPicture = useCallback((picture) => {
    for (const resolve of waiting.current.splice(0)) {
      resolve(picture);
    }
  }, []);
  const takePicture = useCallback(() => {
    if (!isReadyNow()) {
      return Promise.resolve(null);
    }
    return new Promise((resolve) => {
      waiting.current.push(resolve);
      tell('remember');
      setTimeout(() => {
        waiting.current = waiting.current.filter((other) => other !== resolve);
        resolve(null);
      }, REMEMBER_PATIENCE_MS);
    });
  }, [isReadyNow]);
  return { takePicture, onPicture };
}

// The ways the page is loaded again: showEdit once one of its files was edited, catchUp when fusen is back and it may
// have been, and showNewVersion once there is another version to show a guest.
function useLoading({ post, isReadyNow, takePicture, toMark }) {
  const reload = useCallback(
    (isEdited) => {
      if (isReadyNow()) {
        post('reload', { isEdited });
      } else {
        loadAfresh();
      }
    },
    [post, isReadyNow],
  );
  const showEdit = useCallback(() => reload(true), [reload]);
  const catchUp = useCallback(() => reload(false), [reload]);
  const showNewVersion = useCallback(async () => {
    toMark.current = await takePicture();
    loadAfresh();
  }, [takePicture, toMark]);
  return { showEdit, catchUp, showNewVersion };
}

export function useFrame(dispatch, flash) {
  const [status, setStatus] = useState('loading');
  const statusNow = useRef(status);
  const wasAnswered = useRef(false);
  const [spots, setSpots] = useState(NO_SPOTS);
  const [changes, setChanges] = useState(NO_CHANGES);
  // The name of the load of the page that shows, or showed last.
  const [pageLoad, setPageLoad] = useState(null);
  // The state of the page's source that the page shows, as it says itself; null while it isn't ready.
  const [source, setSource] = useState(null);
  const { scroll, scrollerRef, landing, moveTo, setReach, land, scrollFor } = useScroller();
  const sent = useRef(new Map());
  const toMark = useRef(null);
  const isReadyNow = useCallback(() => statusNow.current === 'ready', []);
  const { takePicture, onPicture } = usePicture(isReadyNow);
  const [photos] = useState(photoBook);

  const post = useCallback((type, data = {}) => {
    if (STATE_MESSAGES.has(type)) {
      sent.current.set(type, data);
    }
    tell(type, data);
  }, []);

  useEffect(() => {
    const become = (next, shown = null) => {
      statusNow.current = next;
      setStatus(next);
      setSource(shown?.source ?? null);
      if (next === 'ready') {
        wasAnswered.current = true;
        setPageLoad(shown.load);
      } else {
        setSpots(NO_SPOTS);
        setChanges(NO_CHANGES);
        land();
      }
    };
    const replay = () => replayTo(sent.current, toMark);
    const stopListening = listen(
      heard({ dispatch, become, replay, moveTo, setReach, land, setSpots, setChanges, onPicture, flash, photos }),
    );
    const stopGreeting = greet(wasAnswered, () => become('away'));
    return () => {
      stopListening();
      stopGreeting();
    };
  }, [dispatch, moveTo, setReach, land, onPicture, flash, photos]);

  const loading = useLoading({ post, isReadyNow, takePicture, toMark });

  return {
    isReady: status === 'ready',
    pageLoad,
    source,
    isAway: status === 'away',
    spots,
    changes,
    scroll,
    scrollerRef,
    landing,
    scrollFor,
    post,
    photos,
    takePicture,
    ...loading,
    goBack: loadAfresh,
  };
}
