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
import { KEYS_FORMAT } from './changes.js';
import { mountPoint } from './host.js';
import { listen } from './live.js';
import { MODES } from './state.js';
import { readJson, readStored, writeJson, writeStored } from './storage.js';
import { wantsDark } from './theme.js';
import { isTypingEvent } from './keys.js';
import { ERROR_TOAST_MS } from './util.js';

const isGone = (error) => [404, 410].includes(error.status);

const withName = (url, name) => (name ? `${url}?name=${encodeURIComponent(name)}` : url);

export function usePageData({ onNewVersion, onServerBack, onServerVersion, flash, name }) {
  const [data, setData] = useState(
    () => SHIPPED_VIEW ?? { page: null, threads: [], people: [], agent: { state: 'offline' } },
  );
  // Why the server is lost, 'stopped' or 'updating', or null while it isn't.
  const [serverLost, setServerLost] = useState(null);
  // sharingNews counts the server's word that a place the page is shared to works differently now.
  const [sharingNews, setSharingNews] = useState(0);
  const latest = useRef(0);
  const reload = useCallback(async () => {
    latest.current += 1;
    const asked = latest.current;
    const next = await request('GET', PAGE_API);
    // A phone whose link was replaced or turned off is a guest now: only loading the page again gives it the guest's
    // page.
    if (IS_PHONE && next.role !== 'owner') {
      location.reload();
      return next;
    }
    if (asked === latest.current) {
      setData(next);
    }
    return next;
  }, []);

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
  // A place that works differently also changes which places are live, which the page's data says, so it loads too.
  if (event === 'sharing') {
    onSharing();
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

const PRINT_KEY = `fusen:published:${KEYS_FORMAT}:${PAGE_ID}`;

export function usePublishedPrint({ version, isChanged, post }) {
  const [print, setPrint] = useState(() => readJson(PRINT_KEY));
  useEffect(() => {
    const isCurrent = version !== null && print?.version === version && isChanged !== false;
    post('compare', { keys: isCurrent ? print.keys : null });
  }, [version, isChanged, print, post]);
  return useCallback((number, keys) => {
    const next = { version: number, keys };
    writeJson(PRINT_KEY, next);
    setPrint(next);
  }, []);
}

export function useFileChanged({ version, loads, flash }) {
  const [isChanged, setChanged] = useState(null);
  useEffect(() => {
    let isCurrent = version !== null && loads > 0;
    const check = async () => {
      try {
        const { changed } = await request('GET', `${PAGE_API}/published`);
        if (isCurrent) {
          setChanged(typeof changed === 'boolean' ? changed : null);
        }
      } catch (error) {
        flash(`Couldn't check for unpublished changes: ${error.message}`, ERROR_TOAST_MS);
      }
    };
    if (isCurrent) {
      void check();
    } else {
      setChanged(null);
    }
    return () => {
      isCurrent = false;
    };
  }, [version, loads, flash]);
  return isChanged;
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

export function usePageActions({ reload, dispatch, flash, clearSelection, onAsked }) {
  return useMemo(() => {
    const action =
      (work) =>
      async (...args) => {
        try {
          await work(...args);
        } catch (error) {
          flash(`Something went wrong: ${error.message}`, ERROR_TOAST_MS);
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
      await request('POST', `${PAGE_API}/comments`, { ...comment, ...asked });
      if (asked.ask) {
        onAsked();
      }
    };

    return {
      post: action(async (body, anchor, name, mode) => {
        await say(signed({ body, anchor }, name), mode);
        dispatch({ type: 'posted' });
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
      remove: action(async (id, plan) => {
        await request('DELETE', commentUrl(id));
        if (!plan.wholeThread) {
          return;
        }
        dispatch({ type: 'closePopovers' });
        flash('Thread deleted');
      }),
    };
  }, [reload, dispatch, flash, clearSelection, onAsked]);
}
