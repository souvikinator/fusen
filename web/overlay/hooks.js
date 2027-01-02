import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from '/_fusen/vendor/htm-preact.js';
import {
  commentUrl,
  IS_GUEST,
  IS_ON_LINK,
  IS_PHONE,
  PAGE_API,
  PAGE_ID,
  request,
  SHIPPED_VIEW,
  UnreachableError,
} from './api.js';
import { PICTURE_FORMAT } from './changes.js';
import { mountPoint } from './host.js';
import { listen } from './live.js';
import { sendPlaced } from './page-file.js';
import { MODES } from './state.js';
import { readJson, readStored, writeJson, writeStored } from './storage.js';
import { wantsDark } from './theme.js';
import { isTypingEvent } from './keys.js';
import { capitalized, ERROR_TOAST_MS } from './util.js';

const isGone = (error) => [404, 410].includes(error.status);

// What the owner or another tab did meanwhile is no failure: the server says what to do next.
const whyNot = ({ status, message }) => (status === 409 ? capitalized(message) : `Something went wrong: ${message}`);

// useNewest keeps the answer to the latest request for url: one that comes in after a later one's is dropped.
function useNewest(url, first = null) {
  const [answer, setAnswer] = useState(first);
  const latest = useRef(0);
  const ask = useCallback(async () => {
    latest.current += 1;
    const asked = latest.current;
    const next = await request('GET', url);
    if (asked === latest.current) {
      setAnswer(next);
    }
    return next;
  }, [url]);
  return [answer, ask];
}

const withName = (url, name) => (name ? `${url}?name=${encodeURIComponent(name)}` : url);

const NO_PAGE = { page: null, threads: [], places: {}, people: [], agent: { state: 'offline' } };

export function usePageData({ onNewVersion, onServerBack, onServerVersion, flash, name }) {
  const [data, ask] = useNewest(PAGE_API, SHIPPED_VIEW ?? NO_PAGE);
  // Why the server is lost, 'stopped' or 'updating', or null while it isn't.
  const [serverLost, setServerLost] = useState(null);
  // sharingNews counts the times the server said that the page is shared differently now.
  const [sharingNews, setSharingNews] = useState(0);
  const reload = useCallback(async () => {
    const next = await ask();
    // A phone whose link was replaced or turned off is a guest now: only loading the page again gives it the guest's
    // page.
    if (IS_PHONE && next.role !== 'owner') {
      location.reload();
    }
  }, [ask]);

  useEffect(() => {
    const refresh = async () => {
      try {
        if (IS_ON_LINK) {
          await reload();
        }
        onNewVersion();
      } catch (error) {
        if (isGone(error)) {
          location.reload();
          return;
        }
        flash(`Couldn't load the new version: ${error.message}`, ERROR_TOAST_MS);
      }
    };
    const onReload = () => void refresh();
    const onBusy = (reason) => flash(reason, ERROR_TOAST_MS);
    const onSharing = () => setSharingNews((count) => count + 1);
    const onFailed = (error) => flash(`Couldn't load the latest comments: ${error.message}`, ERROR_TOAST_MS);
    const onDown = (why) => setServerLost(why);
    const onUp = async () => {
      setServerLost(null);
      // Nothing watched the page's files while the server was away, and a restarted server no longer knows which files
      // the page uses: loading the page again shows it as it is now, and tells the server.
      onServerBack();
      try {
        await reload();
      } catch (error) {
        if (isGone(error)) {
          onReload();
          return;
        }
        onFailed(error);
      }
    };
    return listen(
      withName(`${PAGE_API}/socket`, name),
      (event, reason) => hasHandledLive(event, reason, { reload, onReload, onBusy, onSharing, onFailed }),
      {
        since: SHIPPED_VIEW?.stamp,
        onVersion: onServerVersion,
        onDown: IS_ON_LINK ? undefined : onDown,
        onUp: IS_ON_LINK ? undefined : onUp,
        dropWhenHidden: SHIPPED_VIEW !== null,
      },
    );
  }, [reload, flash, onNewVersion, onServerBack, onServerVersion, name]);

  return { ...data, serverLost, sharingNews, reload };
}

// Resolves to false when the change could not be loaded, so Live tells it again.
async function hasHandledLive(event, reason, { reload, onReload, onBusy, onSharing, onFailed }) {
  if (event === 'reload') {
    onReload();
    return true;
  }
  if (event === 'busy') {
    onBusy(reason);
    return true;
  }
  if (event === 'sharing') {
    onSharing();
    return true;
  }
  try {
    await reload();
  } catch (error) {
    if (isGone(error)) {
      onReload();
      return true;
    }
    onFailed(error);
    return false;
  }
  return true;
}

export function useDismissOnPressOutside(ref, isActive, onDismiss) {
  useEffect(() => {
    const onPointerDown = (event) => {
      if (isActive && !event.composedPath().includes(ref.current)) {
        onDismiss();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [ref, isActive, onDismiss]);
}

export function useStill(point, isMoving, subject) {
  const still = useRef({ point: null, subject: null });
  const { current } = still;
  if (!isMoving || !point || !current.point || current.subject !== subject) {
    still.current = { point, subject };
  }
  return still.current.point;
}

export function useMeasuredHeight() {
  const [element, setElement] = useState(null);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const measure = () => setHeight(element?.offsetHeight ?? 0);
    measure();
    const observer = new ResizeObserver(measure);
    if (element) {
      observer.observe(element);
    }
    return () => observer.disconnect();
  }, [element]);
  return [height, setElement];
}

const THEME_KEY = 'fusen:theme';

function useMediaQuery(query) {
  const [matches, setMatches] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const list = matchMedia(query);
    const onChange = () => setMatches(list.matches);
    list.addEventListener('change', onChange);
    return () => list.removeEventListener('change', onChange);
  }, [query]);
  return matches;
}

export function useTheme(post) {
  const [choice, setChoice] = useState(() => readStored(THEME_KEY));
  const isSystemDark = useMediaQuery('(prefers-color-scheme: dark)');
  const isDark = wantsDark(choice, isSystemDark);

  useEffect(() => {
    mountPoint.dataset.theme = isDark ? 'dark' : 'light';
    post?.('theme', { isDark });
  }, [isDark, post]);

  const toggle = useCallback(() => {
    const next = isDark ? 'light' : 'dark';
    writeStored(THEME_KEY, next);
    setChoice(next);
  }, [isDark]);
  return { isDark, toggle };
}

const PHONE = '(max-width: 640px), (pointer: coarse)';

export const useIsPhone = () => useMediaQuery(PHONE);

export function useVisibleLayer() {
  const ref = useRef(null);
  useEffect(() => {
    const events = ['resize', 'scroll'];
    const place = () => {
      const { offsetLeft, offsetTop, width, height } = visualViewport;
      Object.assign(ref.current.style, {
        transform: `translate(${offsetLeft}px, ${offsetTop}px)`,
        width: `${width}px`,
        height: `${height}px`,
      });
    };
    place();
    for (const event of events) {
      visualViewport.addEventListener(event, place);
    }
    return () => {
      for (const event of events) {
        visualViewport.removeEventListener(event, place);
      }
    };
  }, []);
  return ref;
}

export function useOverview() {
  const [overview, setOverview] = useState(null);
  const [failure, setFailure] = useState(null);
  const latest = useRef(0);
  const reload = useCallback(async () => {
    latest.current += 1;
    const asked = latest.current;
    try {
      const next = await request('GET', '/api/overview');
      if (asked === latest.current) {
        setOverview(next);
        setFailure(null);
      }
    } catch (error) {
      if (asked === latest.current) {
        setFailure(error);
      }
    }
  }, []);
  // isLost says the list couldn't be loaded because fusen didn't answer at all.
  return { overview, problem: failure?.message ?? '', isLost: failure instanceof UnreachableError, reload };
}

// The sharing state is asked for at the start, each time the page loads (pageLoad: its file may have changed), when
// Share opens, and whenever the server says the page is shared differently now (news).
export function useSharingState({ isOpen, news, pageLoad, flash }) {
  const [state, ask] = useNewest(`${PAGE_API}/sharing`);
  const load = useCallback(async () => {
    try {
      const { unchecked } = await ask();
      if (unchecked) {
        flash(`Couldn't check for unpublished changes: ${unchecked}`, ERROR_TOAST_MS);
      }
    } catch (error) {
      flash(`Couldn't load sharing: ${error.message}`, ERROR_TOAST_MS);
    }
  }, [ask, flash]);
  useEffect(() => {
    if (isOpen) {
      void load();
    }
  }, [isOpen, load]);
  useEffect(() => {
    void load();
  }, [news, pageLoad, load]);
  return { state, load };
}

const PRINT_KEY = `fusen:published:${PICTURE_FORMAT}:${PAGE_ID}`;

export function usePublishedPrint({ version, isChanged, post }) {
  const [print, setPrint] = useState(() => readJson(PRINT_KEY));
  useEffect(() => {
    const isCurrent = version !== null && print?.version === version && isChanged !== false;
    post('compare', { picture: isCurrent ? print.picture : null });
  }, [version, isChanged, print, post]);
  return useCallback((number, picture) => {
    const next = { version: number, picture };
    writeJson(PRINT_KEY, next);
    setPrint(next);
  }, []);
}

export function useShortcuts(dispatch) {
  useEffect(() => {
    const onKeyDown = (event) => {
      if (!isTypingEvent(event) && !event.metaKey && !event.ctrlKey && !event.altKey) {
        dispatch({ type: 'key', key: event.key });
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [dispatch]);
}

export function usePageActions({ reload, dispatch, flash, clearSelection, onAsked, onPosted, copy, source }) {
  return useMemo(() => {
    const action =
      (work) =>
      async (...args) => {
        try {
          await work(...args);
        } catch (error) {
          flash(whyNot(error), ERROR_TOAST_MS);
          return false;
        }
        try {
          await reload();
        } catch (error) {
          flash(`Couldn't load the latest comments: ${error.message}`, ERROR_TOAST_MS);
        }
        return true;
      };

    const signed = (comment, name) => (IS_GUEST ? { ...comment, name } : comment);
    const say = async (comment, mode) => {
      const asked = MODES[mode].request;
      const added = await request('POST', `${PAGE_API}/comments`, { ...comment, ...asked });
      if (asked.ask) {
        onAsked();
      }
      return added.comment;
    };

    return {
      post: action(async (body, composer, name, mode) => {
        const { anchor, place, reading } = composer;
        // The state an author's tab shows says whether their thread is ahead of the published copy. A link's is not.
        const shown = IS_ON_LINK ? undefined : source;
        const send = (placed) => say(signed({ body, anchor, source: shown, ...placed }, name), mode);
        const { id } = await sendPlaced(send, { place, reading }, copy);
        onPosted(id, source);
        dispatch({ type: 'posted', composer });
        clearSelection();
      }),
      reply: action((id, body, mode, name) => say(signed({ body, parentId: id }, name), mode)),
      resolve: action(async (id) => {
        await request('POST', `${commentUrl(id)}/resolve`);
        dispatch({ type: 'closePopovers' });
      }),
      reopen: action((id) => request('POST', `${commentUrl(id)}/reopen`)),
      askAgain: action(async (id) => {
        await request('POST', `${commentUrl(id)}/ask-again`);
        onAsked();
      }),
      makePublic: action(async (id) => {
        await request('POST', `${commentUrl(id)}/public`);
        flash('Everyone on the link sees it now');
      }),
      viewBig: (change) => dispatch({ type: 'viewBig', change }),
      remove: action(async (id, plan) => {
        await request('DELETE', commentUrl(id));
        if (!plan.wholeThread) {
          return;
        }
        dispatch({ type: 'closePopovers' });
        flash('Thread deleted');
      }),
    };
  }, [reload, dispatch, flash, clearSelection, onAsked, onPosted, copy, source]);
}
