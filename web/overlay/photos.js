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

// What the page is asked about the thread's next change: what the latest photo tells, and the states of the page it is
// of and the tab shows, which is null in a tab that takes no changes. The page is asked also while the two are one,
// since a later state's look is compared with what it shows now.
export function changeRequestOf(thread, source) {
  if (!source || thread.status === 'resolved' || !thread.photo) {
    return null;
  }
  const latest = thread.changes?.at(-1)?.photo ?? thread.photo;
  const { id: after, says, isGap, source: shownBy } = latest;
  return { id: thread.id, after, says, isGap: isGap === true, shownBy, source };
}

// Keeps what a tab asks the page to photograph: a first photo of each thread it posted, once, and about its change once
// in each load of the page, and again when another photo is the latest. What the page last saw of each thread's thing is
// kept across loads: its look is compared with no other.
export function photoBook() {
  const wanted = new Set();
  const last = new Map();
  const pending = new Map();
  const seen = new Map();
  let loaded;
  let asks = 0;
  const requestFor = (thread) => {
    const isFirstWanted = wanted.delete(thread.id) && !thread.photo;
    return isFirstWanted ? { id: thread.id } : null;
  };
  const isRepeat = ({ id, after, source }) => {
    const previous = last.get(id);
    return previous !== undefined && previous.after === after && previous.source === source;
  };
  const keep = (request) => {
    last.set(request.id, request);
    const known = seen.get(request.id);
    asks += 1;
    const asked = { ...request, ask: asks, ...(known && request.source && { seen: known }) };
    pending.set(asks, asked);
    return asked;
  };
  return {
    want: (id) => wanted.add(id),
    // An answer names its request: one the page took long over must not pass for the answer to a later one.
    answered(ask, saw) {
      const asked = pending.get(ask);
      pending.delete(ask);
      if (asked && saw) {
        seen.set(asked.id, saw);
      }
      return asked;
    },
    requests(threads, load, source) {
      if (load !== loaded) {
        last.clear();
        pending.clear();
        loaded = load;
      }
      const requests = threads
        .map((thread) => requestFor(thread) ?? changeRequestOf(thread, source))
        .filter((request) => request && !isRepeat(request));
      return requests.map((request) => keep(request));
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
