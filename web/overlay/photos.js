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

// What the page is asked for the thread's next change: what the latest photo tells. source is the state of the page the
// tab shows, and null in a tab that takes no changes. While the latest photo is of that state the page was not edited.
// published is the state links show: where the latest photo is of one that never was, they need another, also of a thing
// that is as it was (isForCopy).
export function changeRequestOf(thread, { source, published }) {
  if (!source || thread.status === 'resolved' || !thread.photo) {
    return null;
  }
  const latest = thread.changes?.at(-1)?.photo ?? thread.photo;
  if (latest.source === source) {
    return null;
  }
  const { id: after, says, isGap, isHeld, onCopy } = latest;
  const isForCopy = isHeld === true && !onCopy && source === published;
  return { id: thread.id, after, says, isGap: isGap === true, source, isForCopy };
}

// What makes a request another than the one before it.
const ASKED = ['after', 'source', 'isForCopy'];

// Keeps what a tab asks the page to photograph: a first photo of each thread it posted, until the thread has one, and a
// change. Each is asked once in a load of the page, and again whenever what it would ask differs.
export function photoBook() {
  const wanted = new Map();
  const last = new Map();
  const pending = new Map();
  let loaded;
  let asks = 0;
  // A first photo stays wanted until it came: a page loaded again meanwhile has forgotten it was asked.
  const requestFor = (thread) => {
    if (thread.photo) {
      wanted.delete(thread.id);
    }
    return wanted.has(thread.id) ? { id: thread.id, source: wanted.get(thread.id) } : null;
  };
  const isRepeat = (request) => {
    const previous = last.get(request.id);
    return previous !== undefined && ASKED.every((field) => previous[field] === request[field]);
  };
  const keep = (request) => {
    last.set(request.id, request);
    asks += 1;
    const asked = { ...request, ask: asks };
    pending.set(asks, asked);
    return asked;
  };
  return {
    // source is the state of the page the comment was posted on.
    want: (id, source) => wanted.set(id, source),
    // An answer names its request: one the page took long over must not pass for the answer to a later one.
    answered(ask) {
      const asked = pending.get(ask);
      pending.delete(ask);
      return asked;
    },
    requests(threads, load, states) {
      if (load !== loaded) {
        last.clear();
        pending.clear();
        loaded = load;
      }
      const requests = threads
        .map((thread) => requestFor(thread) ?? changeRequestOf(thread, states))
        .filter((request) => request && !isRepeat(request));
      return requests.map((request) => keep(request));
    },
  };
}

// Nothing stands where the thing stood. Whether the same words are elsewhere on the page now is not told.
const REMOVED = 'Removed or moved';

// What the tag on the answer that made change number k says.
export function tagOf(changes, k) {
  if (changes[k - 1].after.isGap) {
    return REMOVED;
  }
  return changes.length === 1 ? 'Changed' : `Change ${k}`;
}

// What the folded photo of a thread with changes says.
export function captionOf(changes) {
  const what = changes.at(-1).after.isGap ? REMOVED : plural(changes.length, 'change');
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
