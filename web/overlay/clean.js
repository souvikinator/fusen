import { clamp } from './geometry.js';
import limits from './limits.js';

const isNumber = (value) => typeof value === 'number' && Number.isFinite(value);
export const text = (value, limit) => (typeof value === 'string' ? value.slice(0, limit) : undefined);
export const point = (value) => (isNumber(value?.x) && isNumber(value?.y) ? { x: value.x, y: value.y } : null);
export const distance = (value) => (isNumber(value) ? Math.max(value, 0) : 0);
const fraction = (value) => (isNumber(value) ? clamp(value, 0, 1) : undefined);

const cleanOpens = (opens) => {
  const kept = Array.isArray(opens)
    ? opens
        .map((selector) => text(selector, limits.anchorOpens.runes))
        .filter(Boolean)
        .slice(-limits.anchorOpens.count)
    : [];
  return kept.length > 0 ? kept : undefined;
};

const withoutMissing = (fields) =>
  Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));

const cleanTexts = (anchor) =>
  withoutMissing(
    Object.fromEntries(Object.entries(limits.anchor).map(([field, limit]) => [field, text(anchor?.[field], limit)])),
  );

function cleanMeasure(measure) {
  const isKnown = limits.anchorMeasuredFrom.includes(measure?.of) && isNumber(measure.at) && isNumber(measure.by);
  return isKnown ? { of: measure.of, at: clamp(measure.at, 0, 1), by: measure.by } : null;
}

function cleanNear(near) {
  const piece = cleanTexts(near?.piece);
  const across = cleanMeasure(near?.across);
  const down = cleanMeasure(near?.down);
  return across && down && Object.keys(piece).length > 0 ? { piece, across, down } : undefined;
}

export function cleanAnchor(anchor) {
  if (!anchor || typeof anchor !== 'object') {
    return null;
  }
  return withoutMissing({
    ...cleanTexts(anchor),
    x: fraction(anchor.x),
    y: fraction(anchor.y),
    opens: cleanOpens(anchor.opens),
    near: cleanNear(anchor.near),
  });
}

const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const isSource = (source) => typeof source === 'string' && source !== '';
const SOURCE_LENGTH = 64;

// A place as the page remembered it: fusen reads its memory only back in a page.
const cleanPlace = (place) =>
  isSource(place?.source) && isObject(place.memory) ? { source: place.source, memory: place.memory } : null;

const cleanReading = (reading) => (Array.isArray(reading) ? reading : null);

// The place of a comment that is being written comes with its reading, or not at all.
export function cleanRemembered(message) {
  const place = cleanPlace(message?.place);
  const reading = cleanReading(message?.reading);
  return place && reading ? { place, reading } : {};
}

// The places the page took again, all in one reading.
export function cleanPlaces({ source, reading, memories, isStood }) {
  const kept = isObject(memories) ? Object.entries(memories).filter(([, memory]) => isObject(memory)) : [];
  return isSource(source) && cleanReading(reading) && kept.length > 0
    ? { source, reading, memories: Object.fromEntries(kept), isStood: isStood === true }
    : null;
}

export const cleanIds = (ids) => new Set(Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : []);

// What a pin is marked with to tell about its thing.
const SPOT_MARKS = new Set(['removed', 'changed', 'unsure']);

// cleanMarks maps each thread whose pin the page marks to its mark.
export function cleanMarks(marks) {
  const entries = marks && typeof marks === 'object' ? Object.entries(marks) : [];
  return new Map(entries.filter(([, mark]) => SPOT_MARKS.has(mark)));
}

// cleanPoints maps each thread the page placed to its point, and each one it looked for and couldn't place to null.
export function cleanPoints(points, missing) {
  const out = Object.create(null);
  for (const id of cleanIds(missing)) {
    out[id] = null;
  }
  const entries = Array.isArray(points) ? points : [];
  for (const entry of entries) {
    const at = point(entry);
    if (at && typeof entry.id === 'string') {
      out[entry.id] = at;
    }
  }
  return out;
}

export function cleanBubble(bubble) {
  const at = point(bubble);
  const pin = point(bubble?.pin);
  const anchor = cleanAnchor(bubble?.anchor);
  return at && pin && anchor ? { ...at, pin, anchor, ...cleanRemembered(bubble) } : null;
}

const count = (value) => (isNumber(value) ? Math.max(0, Math.floor(value)) : 0);

export function cleanChanges(message) {
  return {
    count: count(message.count),
    position: isNumber(message.position) ? message.position : -1,
    isUpdate: message.isUpdate === true,
    unpublished: isNumber(message.unpublished) ? count(message.unpublished) : null,
  };
}

const IMAGES = new Set(['image/webp', 'image/jpeg']);

const isSide = (value) => Number.isSafeInteger(value) && value >= 1 && value <= limits.photoSide;
const isShare = (value) => isNumber(value) && value >= 0 && value <= 1;

const cleanBox = (box) =>
  [box?.x, box?.y, box?.width, box?.height].every((value) => isShare(value))
    ? { x: box.x, y: box.y, width: box.width, height: box.height }
    : null;

const cleanLines = (lines) =>
  Array.isArray(lines)
    ? lines
        .slice(0, limits.photoLines)
        .map((line) => cleanBox(line))
        .filter(Boolean)
    : undefined;

const isImage = (image) =>
  image instanceof Blob && IMAGES.has(image.type) && image.size <= limits.photoKilobytes * 1024;

// What only some photos say: that they are of a gap, and the state of the page they are of.
const onlySome = ({ isGap, source }) => ({
  isGap: isGap === true || undefined,
  source: isSource(source) ? source : undefined,
});

const isPhotoKey = (key) => typeof key === 'string' && key.length <= limits.photoShowsRunes;

// What the page tells it sees of a thread's thing, or nothing.
export function cleanSeen(seen) {
  const { shows, window, source } = seen ?? {};
  const isKept = isPhotoKey(shows) && isPhotoKey(window) && isSource(source) && source.length <= SOURCE_LENGTH;
  return isKept ? { shows, window, source } : null;
}

// A photo the page took, as fusen keeps it, or nothing.
export function cleanPhoto(photo) {
  const mark = cleanBox(photo?.mark);
  const isSized = isSide(photo?.width) && isSide(photo?.height);
  const isNamed = [photo?.shows, photo?.says].every((key) => isPhotoKey(key));
  if (!mark || !isSized || !isNamed || !isImage(photo.image)) {
    return null;
  }
  const { image, width, height, shows, says } = photo;
  const lines = cleanLines(photo.lines);
  return withoutMissing({ image, width, height, mark, lines, shows, says, ...onlySome(photo) });
}
