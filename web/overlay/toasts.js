import { useCallback, useEffect, useRef, useState } from '/_fusen/vendor/htm-preact.js';
import { authorLabel, joinedText, messagesOf, newcomers, newsOf, newsText, personName } from './state.js';

const TOAST_MS = 2200;
const NEWS_MS = 7000;
const HINT_MS = 2000;

export function useToast() {
  const [toast, setToast] = useState(null);
  const timer = useRef();
  const count = useRef(0);
  const notify = useCallback((note, ms = NEWS_MS) => {
    clearTimeout(timer.current);
    count.current += 1;
    setToast({ ...note, key: count.current });
    timer.current = setTimeout(() => setToast(null), ms);
  }, []);
  const flash = useCallback((text, ms = TOAST_MS) => notify({ text }, ms), [notify]);
  const dismiss = useCallback(() => {
    clearTimeout(timer.current);
    setToast(null);
  }, []);
  useEffect(() => () => clearTimeout(timer.current), []);
  return { toast, flash, notify, dismiss };
}

// For a page that has no comments when it loads. Deleting the last one later doesn't make you new to it.
export function useStartHint({ isLoaded, hasThreads }, flash) {
  const isDecided = useRef(false);
  useEffect(() => {
    if (!isLoaded || isDecided.current) {
      return;
    }
    isDecided.current = true;
    if (!hasThreads) {
      flash('Press C or pick Comment, then click anywhere. Or select text.', HINT_MS);
    }
  }, [isLoaded, hasThreads, flash]);
}

export function useNews({ numbered, viewer, isLoaded, openId, isHeld }, notify, onShow) {
  const known = useRef(null);
  useEffect(() => {
    if (!isLoaded) {
      return;
    }
    const ids = numbered.flatMap(({ thread }) => messagesOf(thread).map((comment) => comment.id));
    if (known.current === null) {
      known.current = new Set(ids);
      return;
    }
    const news = newsOf(numbered, known.current, viewer);
    if (isHeld) {
      for (const { comment, thread } of news) {
        if (thread.id === openId) {
          known.current.add(comment.id);
        }
      }
      return;
    }
    known.current = new Set(ids);
    if (news.length === 0) {
      return;
    }
    const [first] = news;
    notify({
      text: newsText(news, viewer),
      who: { author: first.comment.author, name: authorLabel(first.comment, viewer) },
      action: { label: 'Show', run: () => onShow(first.thread.id) },
    });
  }, [numbered, viewer, isLoaded, openId, isHeld, notify, onShow]);
}

export function usePeopleNews({ people, isLoaded, isHeld }, toaster) {
  const known = useRef(null);
  const { toast, notify } = toaster;
  const isBusy = Boolean(toast?.action);
  useEffect(() => {
    if (!isLoaded) {
      return;
    }
    const came = known.current === null ? [] : newcomers(known.current, people);
    known.current = new Set([...(known.current ?? []), ...people.map((person) => person.key)]);
    if (isBusy || isHeld || came.length === 0) {
      return;
    }
    const [first] = came;
    notify({
      text: joinedText(came),
      who: { author: first.role === 'owner' ? 'user' : 'guest', name: personName(first) },
    });
  }, [people, isLoaded, notify, isBusy, isHeld]);
}
