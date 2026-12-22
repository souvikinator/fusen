import { useCallback, useEffect, useRef, useState } from '/_fusen/vendor/htm-preact.js';
import { PAGE_ID } from './api.js';
import { isUnread, latestAt, seenAll } from './state.js';
import { GUEST_NAME_LENGTH } from './util.js';

const seenKey = (pageId) => `fusen:seen:${pageId}`;
const BAR_KEY = 'fusen:bar';

export const readStored = (key) => localStorage.getItem(key);

export const writeStored = (key, value) =>
  value === null ? localStorage.removeItem(key) : localStorage.setItem(key, value);

const isFlagOn = (key) => readStored(key) === '1';

const writeFlag = (key, isOn) => writeStored(key, isOn ? '1' : '0');

export function readJson(key) {
  const stored = readStored(key) ?? 'null';
  try {
    return JSON.parse(stored);
  } catch (error) {
    if (error instanceof SyntaxError) {
      return null;
    }
    throw error;
  }
}

export const writeJson = (key, value) => writeStored(key, value === null ? null : JSON.stringify(value));

export const readSeen = (pageId) => readJson(seenKey(pageId));

export function useStoredChoice(key, choices) {
  const [choice, setChoice] = useState(() => {
    const stored = readStored(key);
    return choices.includes(stored) ? stored : choices[0];
  });
  const choose = useCallback(
    (next) => {
      writeStored(key, next);
      setChoice(next);
    },
    [key],
  );
  return [choice, choose];
}

const FOLD_KEY = 'fusen:toolbar-folded';

export const withRememberedFold = (ui) => ({ ...ui, isFolded: isFlagOn(FOLD_KEY) });

const CARD_SIZE_KEY = 'fusen:thread-size';

function readCardSize() {
  const size = readJson(CARD_SIZE_KEY);
  return Number.isFinite(size?.width) && Number.isFinite(size?.height) ? size : null;
}

export function useCardSize() {
  const [size, setSize] = useState(readCardSize);
  const keep = useCallback((next) => {
    writeJson(CARD_SIZE_KEY, next);
    setSize(next);
  }, []);
  return [size, keep];
}

export function useRememberFold(isFolded) {
  useEffect(() => writeFlag(FOLD_KEY, isFolded), [isFolded]);
}

const GUEST_NAME_KEY = 'fusen:guest-name';

export function useGuestName() {
  const [name, setName] = useState(() => readStored(GUEST_NAME_KEY) ?? '');
  const choose = useCallback((chosen) => {
    const trimmed = chosen.trim().slice(0, GUEST_NAME_LENGTH);
    writeStored(GUEST_NAME_KEY, trimmed);
    setName(trimmed);
  }, []);
  const rename = useCallback(() => {
    const chosen = prompt('Your name, shown with your comments:', name);
    if (chosen !== null) {
      choose(chosen);
    }
  }, [name, choose]);
  return { name, choose, rename };
}

export function useSeen({ threads, viewer, isLoaded, openThread }) {
  const [seen, setSeen] = useState(() => readSeen(PAGE_ID));
  useEffect(() => {
    if (seen === null && isLoaded) {
      setSeen(seenAll(threads));
    }
  }, [seen, isLoaded, threads]);
  useEffect(() => {
    if (seen !== null) {
      writeJson(seenKey(PAGE_ID), seen);
    }
  }, [seen]);
  useEffect(() => {
    if (seen === null || !openThread) {
      return;
    }
    const at = latestAt(openThread);
    if (seen[openThread.id] !== at) {
      setSeen((current) => ({ ...current, [openThread.id]: at }));
    }
  }, [seen, openThread]);
  const isUnreadNow = useCallback((thread) => seen !== null && isUnread(thread, seen, viewer), [seen, viewer]);
  const seenNow = useRef(seen);
  seenNow.current = seen;
  const lastSeenOf = useCallback((id) => seenNow.current?.[id], []);
  return { isUnread: isUnreadNow, lastSeenOf };
}

const isSpot = (spot) => Number.isFinite(spot?.fx) && Number.isFinite(spot?.fy);

export function useBarSpot() {
  const [spot, setSpot] = useState(() => {
    const saved = readJson(BAR_KEY);
    return isSpot(saved) ? saved : null;
  });
  const keep = useCallback((next) => {
    setSpot(next);
    writeJson(BAR_KEY, next);
  }, []);
  return [spot, keep];
}
