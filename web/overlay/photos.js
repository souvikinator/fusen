// What a thread's photos tell, and which ones a tab asks the page for.
import { clamp } from './geometry.js';
import { messagesOf } from './state.js';
import { plural } from './util.js';

// The windows a photo is shown through, in page pixels: in a thread's card, and in the big view.
export const CARD_VIEW = { width: 360, ratio: 0.56 };
export const BIG_VIEW = { width: 520, ratio: 0.6 };
// The room left before a mark too big to be centred, and the room a mark keeps beside it to count as fitting across.
const LEAD = 24;
const SIDES = 2 * LEAD;

// The thread's first photo, and each change since: an answer with a photo, with the photos before and after it.
export function changesOf(thread) {
  const first = thread.photo ?? null;
  const changes = [];
  let before = first;
  const photographed = first ? thread.replies.filter((message) => message.photo) : [];
  for (const message of photographed) {
    changes.push({ message, before, after: message.photo });
    before = message.photo;
  }
  return { first, changes };
}

// The agent's answer that may get an after photo, with what the photo before it shows and the state of the page the
// answer was written on. A change made after an answer is not that answer's, so its photo is of that state only.
export function candidateOf(thread) {
  if (thread.status === 'resolved' || !thread.photo) {
    return null;
  }
  const messages = messagesOf(thread);
  const latest = messages.findLastIndex((message) => message.photo);
  const answer = messages.slice(latest + 1).findLast((message) => message.author === 'agent');
  return answer?.source ? { message: answer, since: messages[latest].photo.shows, source: answer.source } : null;
}

// Keeps what a tab asks the page to photograph: a first photo of each thread it posted, once, and an after photo of an
// answer once in each load of the page.
export function photoBook() {
  const wanted = new Set();
  const asked = new Set();
  let loaded;
  const requestFor = (thread) => {
    const isFirstWanted = wanted.delete(thread.id) && !thread.photo;
    const candidate = isFirstWanted ? { message: thread } : candidateOf(thread);
    if (!candidate || asked.has(candidate.message.id)) {
      return null;
    }
    const { message, since, source } = candidate;
    return { id: thread.id, for: message.id, ...(since !== undefined && { since, source }) };
  };
  return {
    want: (id) => wanted.add(id),
    isAsked: (id) => asked.has(id),
    requests(threads, load) {
      if (load !== loaded) {
        asked.clear();
        loaded = load;
      }
      const requests = threads.map((thread) => requestFor(thread)).filter(Boolean);
      for (const request of requests) {
        asked.add(request.for);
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
