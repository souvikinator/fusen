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

export function cleanAnchor(anchor) {
  if (!anchor || typeof anchor !== 'object') {
    return null;
  }
  const clean = { x: fraction(anchor.x), y: fraction(anchor.y), opens: cleanOpens(anchor.opens) };
  for (const [field, limit] of Object.entries(limits.anchor)) {
    clean[field] = text(anchor[field], limit);
  }
  return Object.fromEntries(Object.entries(clean).filter(([, value]) => value !== undefined));
}

export const cleanIds = (ids) => new Set(Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : []);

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
  return at && pin && anchor ? { ...at, pin, anchor } : null;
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
