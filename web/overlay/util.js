import limits from './limits.js';

export const GUEST_NAME_LENGTH = limits.guestNameRunes;

export const NOBODY = [];

export const ERROR_TOAST_MS = 5000;

const SECOND = 1;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const plural = (count, word, many = `${word}s`) => `${count} ${count === 1 ? word : many}`;

// initial is the letter a name's avatar shows. An emoji takes two places in a string, so its first place alone is broken.
export function initial(name) {
  const [first = ''] = name;
  return first.toUpperCase();
}

export function capitalized(sentence) {
  const [first = ''] = sentence;
  return first.toUpperCase() + sentence.slice(first.length);
}

export function timeAgo(iso) {
  const seconds = (Date.now() - new Date(iso)) / 1000;
  if (seconds < MINUTE) {
    return 'just now';
  }
  if (seconds < HOUR) {
    return `${Math.floor(seconds / MINUTE)}m ago`;
  }
  if (seconds < DAY) {
    return `${Math.floor(seconds / HOUR)}h ago`;
  }
  return new Date(iso).toLocaleDateString();
}

const PLACE_TITLES = { cloudflare: 'Cloudflare', wifi: 'Same wifi', gist: 'GitHub gist' };

export const placeTitle = (name) => PLACE_TITLES[name] ?? name;

export function trackPointer(event, { onMove, onEnd }) {
  const element = event.currentTarget;
  element.setPointerCapture(event.pointerId);
  element.addEventListener('pointermove', onMove);
  element.addEventListener(
    'lostpointercapture',
    () => {
      element.removeEventListener('pointermove', onMove);
      onEnd();
    },
    { once: true },
  );
}

export const placeAt = (x, y) => `left:${x}px; top:${y}px`;
