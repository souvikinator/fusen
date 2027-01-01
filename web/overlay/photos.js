// What a thread's photos tell, and which ones a tab asks the page for.
import { clamp } from './geometry.js';
import { plural } from './util.js';

// The windows a photo is shown through, in page pixels: in a thread's card, and in the big view.
export const CARD_VIEW = { width: 360, ratio: 0.56 };
export const BIG_VIEW = { width: 520, ratio: 0.6 };
// The room left before a mark too big to be centred, and the room a mark keeps beside it to count as fitting across.
const LEAD = 24;
const SIDES = 2 * LEAD;

// The thread's first photo, and each change since, with the photos before and after it and the answer that made it, if
// one did.
export function changesOf(thread) {
  const first = thread.photo ?? null;
  const list = first ? (thread.changes ?? []) : [];
  const changes = list.map((change, k) => ({
    message: thread.replies.find(({ id }) => id === change.answer),
    before: k === 0 ? first : list[k - 1].photo,
    after: change.photo,
    createdAt: change.createdAt,
  }));
  return { first, changes };
}

// An answer of the agent's that a change may be: written on the state the tab shows, and named by none. Which answer a
// change is of is the store's to say.
const isAnswerWaiting = ({ replies, changes = [] }, source) =>
  replies.some(
    (reply) =>
      reply.author === 'agent' && reply.source === source && changes.every(({ answer }) => answer !== reply.id),
  );

// What the page is asked for the thread's next change: what the latest photo tells, and whether an answer waits for one.
// source is the state of the page the tab shows, and null in a tab that takes no changes. While the latest photo is of
// that state the page was not edited since, and an area that shows something else is only another window's.
export function changeRequestOf(thread, source) {
  if (!source || thread.status === 'resolved' || !thread.photo) {
    return null;
  }
  const latest = thread.changes?.at(-1)?.photo ?? thread.photo;
  if (latest.source === source) {
    return null;
  }
  const { id: after, shows, says, isGap } = latest;
  const isAnswered = isAnswerWaiting(thread, source);
  return { id: thread.id, after, shows, says, isGap: isGap === true, source, isAnswered };
}

// Keeps what a tab asks the page to photograph: a first photo of each thread it posted, once, and a change whenever what
// it would ask of a thread differs from what it last asked in this load of the page.
export function photoBook() {
  const wanted = new Set();
  const last = new Map();
  const pending = new Map();
  let loaded;
  const requestFor = (thread) => {
    const isFirstWanted = wanted.delete(thread.id) && !thread.photo;
    return isFirstWanted ? { id: thread.id } : null;
  };
  const isRepeat = ({ id, after, isAnswered }) => {
    const previous = last.get(id);
    return previous !== undefined && previous.after === after && previous.isAnswered === isAnswered;
  };
  const keep = (request) => {
    last.set(request.id, request);
    pending.set(request.id, [...(pending.get(request.id) ?? []), request]);
  };
  return {
    want: (id) => wanted.add(id),
    // The page answers in the order it was asked, so an answer goes with the oldest request of its thread still open.
    answered: (id) => pending.get(id)?.shift(),
    requests(threads, load, source) {
      if (load !== loaded) {
        last.clear();
        pending.clear();
        loaded = load;
      }
      const requests = threads
        .map((thread) => requestFor(thread) ?? changeRequestOf(thread, source))
        .filter((request) => request && !isRepeat(request));
      for (const request of requests) {
        keep(request);
      }
      return requests;
    },
  };
}

// What the tag on the answer that made change number k says.
export function tagOf(changes, k) {
  if (changes[k - 1].after.isGap) {
    return 'Removed';
  }
  return changes.length === 1 ? 'Changed' : `Change ${k}`;
}

// What the folded photo of a thread with changes says.
export function captionOf(changes) {
  const what = changes.at(-1).after.isGap ? 'Removed' : plural(changes.length, 'change');
  return `${what}, before and after`;
}

const startOf = (low, length, { crop, whole, fits }) => {
  const start = length > fits ? low - LEAD : low + length / 2 - crop / 2;
  return clamp(start, 0, whole - crop);
};

// The part of a photo a window of this width and ratio shows: where the image and the marks go, in percent of it.
export function windowOf(photo, { width, ratio }) {
  const across = Math.min(photo.width, width);
  const down = Math.min(photo.height, across * ratio);
  const { mark } = photo;
  const left = startOf(mark.x * photo.width, mark.width * photo.width, {
    crop: across,
    whole: photo.width,
    fits: across - SIDES,
  });
  const top = startOf(mark.y * photo.height, mark.height * photo.height, {
    crop: down,
    whole: photo.height,
    fits: down,
  });
  const place = (box) => ({
    left: ((box.x * photo.width - left) / across) * 100,
    top: ((box.y * photo.height - top) / down) * 100,
    width: ((box.width * photo.width) / across) * 100,
    height: ((box.height * photo.height) / down) * 100,
  });
  return {
    ratio: across / down,
    image: { width: (photo.width / across) * 100, left: (-left / across) * 100 || 0, top: (-top / down) * 100 || 0 },
    mark: place(mark),
    lines: (photo.lines ?? []).map((line) => place(line)),
  };
}
