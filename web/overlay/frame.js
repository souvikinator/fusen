import { useCallback, useEffect, useRef, useState } from '/_fusen/vendor/htm-preact.js';
import { FRAME_ORIGIN } from './api.js';
import { cleanKeys } from './changes.js';
import { cleanAnchor, cleanBubble, cleanChanges, cleanIds, cleanPoints, point, text } from './clean.js';
import { SHORTCUT_KEYS } from './keys.js';
import { DARKEN } from './styles.js';

const frameElement = document.querySelector('#fusen-page');

const target = FRAME_ORIGIN === 'null' ? '*' : FRAME_ORIGIN;

const PROBE_PATIENCE_MS = 1500;
const REMEMBER_PATIENCE_MS = 400;

const STATE_MESSAGES = new Set(['threads', 'open', 'mode', 'theme', 'compare', 'room']);

// Where the page placed each thread, and the threads whose spot was removed from it.
const NO_SPOTS = { points: {}, gone: new Set() };
const NO_CHANGES = { count: 0, position: -1, isUpdate: false, unpublished: null };

const tell = (type, data = {}) => frameElement.contentWindow?.postMessage({ fusen: type, ...data }, target);

const loadAfresh = () => frameElement.setAttribute('src', frameElement.getAttribute('src'));

function withVersion(version) {
  const url = new URL(frameElement.getAttribute('src'), location.href);
  url.searchParams.set('v', String(version));
  return `${url.pathname}${url.search}`;
}

const heard = (shell) => ({
  ready: (message) => {
    shell.become('ready');
    const title = text(message.title, 200);
    if (title) {
      document.title = `${title} · fusen`;
    }
    shell.replay();
  },
  leave: () => shell.become('loading'),
  points: (message) => {
    shell.setSpots({ points: cleanPoints(message.points, message.missing), gone: cleanIds(message.gone) });
    shell.moveTo(point(message.scroll));
  },
  scroll: (message) => shell.moveTo(point(message)),
  pin: (message) => {
    const at = point(message);
    if (at) {
      shell.dispatch({ type: 'pin', composer: { anchor: cleanAnchor(message.anchor), ...at } });
    }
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
  blocks: (message) => shell.onBlocks(cleanKeys(message.keys)),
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

function useScroller() {
  const scroller = useRef(null);
  const scroll = useRef({ x: 0, y: 0 });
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
  return { scroll, scrollerRef, moveTo };
}

function replayTo(sent, toMark) {
  for (const [type, data] of sent) {
    tell(type, data);
  }
  const keys = toMark.current;
  if (!keys) {
    return;
  }
  toMark.current = null;
  tell('mark', { keys });
}

function useProbeKeys(isReadyNow) {
  const waiting = useRef([]);
  const onBlocks = useCallback((keys) => {
    for (const resolve of waiting.current.splice(0)) {
      resolve(keys);
    }
  }, []);
  const pageKeys = useCallback(() => {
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
  return { pageKeys, onBlocks };
}

export function useFrame(dispatch) {
  const [status, setStatus] = useState('loading');
  const statusNow = useRef(status);
  const wasAnswered = useRef(false);
  const [spots, setSpots] = useState(NO_SPOTS);
  const [changes, setChanges] = useState(NO_CHANGES);
  const [loads, setLoads] = useState(0);
  const { scroll, scrollerRef, moveTo } = useScroller();
  const sent = useRef(new Map());
  const toMark = useRef(null);
  const isReadyNow = useCallback(() => statusNow.current === 'ready', []);
  const { pageKeys, onBlocks } = useProbeKeys(isReadyNow);

  const post = useCallback((type, data = {}) => {
    if (STATE_MESSAGES.has(type)) {
      sent.current.set(type, data);
    }
    tell(type, data);
  }, []);

  useEffect(() => {
    const become = (next) => {
      statusNow.current = next;
      setStatus(next);
      if (next === 'ready') {
        wasAnswered.current = true;
        setLoads((count) => count + 1);
      } else {
        setSpots(NO_SPOTS);
        setChanges(NO_CHANGES);
      }
    };
    const replay = () => replayTo(sent.current, toMark);
    const stopListening = listen(heard({ dispatch, become, replay, moveTo, setSpots, setChanges, onBlocks }));
    const stopGreeting = greet(wasAnswered, () => become('away'));
    return () => {
      stopListening();
      stopGreeting();
    };
  }, [dispatch, moveTo, onBlocks]);

  const reloadPage = useCallback(() => {
    if (isReadyNow()) {
      post('reload');
    } else {
      loadAfresh();
    }
  }, [post, isReadyNow]);

  const showVersion = useCallback(
    async (version) => {
      toMark.current = await pageKeys();
      frameElement.setAttribute('src', withVersion(version));
    },
    [pageKeys],
  );

  return {
    isReady: status === 'ready',
    loads,
    isAway: status === 'away',
    spots,
    changes,
    scroll,
    scrollerRef,
    post,
    pageKeys,
    reloadPage,
    showVersion,
    goBack: loadAfresh,
  };
}
