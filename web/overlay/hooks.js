import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from '/_fusen/vendor/htm-preact.js';
import { commentUrl, IS_GUEST, IS_ON_LINK, PAGE_API, PAGE_ID, request, SHIPPED_VIEW } from './api.js';
import { KEYS_FORMAT } from './changes.js';
import { mountPoint } from './host.js';
import { listen } from './live.js';
import { MODES } from './state.js';
import { readJson, readStored, writeJson, writeStored } from './storage.js';
import { wantsDark } from './theme.js';
import { ERROR_TOAST_MS, isTypingEvent } from './util.js';

const isGone = (error) => [404, 410].includes(error.status);

const withName = (url, name) => (name ? `${url}?name=${encodeURIComponent(name)}` : url);

export function usePageData({ onNewVersion, onServerVersion, flash, name }) {
  const [data, setData] = useState(
    () => SHIPPED_VIEW ?? { page: null, threads: [], people: [], agent: { state: 'offline' } },
  );
  const latest = useRef(0);
  const reload = useCallback(async () => {
    latest.current += 1;
    const asked = latest.current;
    const next = await request('GET', PAGE_API);
    if (asked === latest.current) {
      setData(next);
    }
    return next;
  }, []);

  useEffect(() => {
    const refresh = async () => {
      try {
        const next = IS_ON_LINK ? await reload() : null;
        onNewVersion(next?.version?.number);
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
    const onFailed = (error) => flash(`Couldn't load the latest comments: ${error.message}`, ERROR_TOAST_MS);
    return listen(
      withName(`${PAGE_API}/socket`, name),
      (event, reason) => onLive(event, reason, { reload, onReload, onBusy, onFailed }),
      {
        since: SHIPPED_VIEW?.stamp,
        onVersion: onServerVersion,
        dropWhenHidden: SHIPPED_VIEW !== null,
      },
    );
  }, [reload, flash, onNewVersion, onServerVersion, name]);

  return { ...data, reload };
}

async function onLive(event, reason, { reload, onReload, onBusy, onFailed }) {
  if (event === 'reload') {
    onReload();
    return;
  }
  if (event === 'busy') {
    onBusy(reason);
    return;
  }
  try {
    await reload();
  } catch (error) {
    if (isGone(error)) {
      onReload();
      return;
    }
    onFailed(error);
    throw error;
  }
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

export function useOverview({ page, threads, agent }, isOpen, flash) {
  const [overview, setOverview] = useState({ pages: [], update: null });
  const [asks, setAsks] = useState(0);
  useEffect(() => {
    let isStale = false;
    const load = async () => {
      try {
        const data = await request('GET', '/api/overview');
        if (!isStale) {
          setOverview({ pages: data.pages, update: data.update });
        }
      } catch (error) {
        if (!isStale) {
          flash(`Couldn't load the pages: ${error.message}`, ERROR_TOAST_MS);
        }
      }
    };
    void load();
    return () => {
      isStale = true;
    };
  }, [threads.length, agent.state, page?.status, asks, isOpen, flash]);
  const reload = useCallback(() => setAsks((count) => count + 1), []);
  return { pages: overview.pages, update: overview.update, fusenVersion: overview.update?.current ?? '', reload };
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
      finish: action(async () => {
        await request('POST', `${PAGE_API}/done`);
        flash('Review finished. The agent can wrap up.');
      }),
      reopenReview: action(async () => {
        await request('POST', `${PAGE_API}/reopen`);
        flash('Review open again');
      }),
    };
  }, [reload, dispatch, flash, clearSelection, onAsked]);
}
