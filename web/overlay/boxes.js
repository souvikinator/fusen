const CONTAINS_FIXED = new Set(['paint', 'layout', 'strict', 'content']);
const HALF_PIXEL = 0.5;

export const styleOf = (element) => element.ownerDocument.defaultView.getComputedStyle(element);
export const clamp = (value, low, high) => Math.min(Math.max(value, low), high);
export const hasArea = (rect) => rect.width > 0 && rect.height > 0;

export const scrollerOf = (doc) => doc.scrollingElement ?? doc.documentElement;
const isPage = (box) => box === box.ownerDocument.documentElement || box === scrollerOf(box.ownerDocument);
const frameOf = (doc) => (doc === document ? null : doc.defaultView.frameElement);

function drawnScale(box) {
  const rect = box.getBoundingClientRect();
  return {
    x: box.offsetWidth > 0 ? rect.width / box.offsetWidth : 1,
    y: box.offsetHeight > 0 ? rect.height / box.offsetHeight : 1,
  };
}

const scrollScale = (box) => (isPage(box) ? { x: 1, y: 1 } : drawnScale(box));

export function innerScale(box) {
  const matrix = box.getScreenCTM?.();
  if (!matrix) {
    return drawnScale(box);
  }
  const scale = { x: Math.hypot(matrix.a, matrix.b), y: Math.hypot(matrix.c, matrix.d) };
  return scale.x > 0 && scale.y > 0 ? scale : { x: 1, y: 1 };
}

export function insideOf(box) {
  if (isPage(box)) {
    const { clientWidth, clientHeight } = scrollerOf(box.ownerDocument);
    return { left: 0, top: 0, right: clientWidth, bottom: clientHeight };
  }
  const rect = box.getBoundingClientRect();
  if (box.clientWidth === 0 && box.clientHeight === 0) {
    return rect;
  }
  const scale = drawnScale(box);
  const left = rect.left + box.clientLeft * scale.x;
  const top = rect.top + box.clientTop * scale.y;
  return { left, top, right: left + box.clientWidth * scale.x, bottom: top + box.clientHeight * scale.y };
}

const leftScrollRoom = (box) => (styleOf(box).direction === 'rtl' ? box.scrollWidth - box.clientWidth : 0);

export function areaOf(box) {
  const inside = insideOf(box);
  const scroller = isPage(box) ? scrollerOf(box.ownerDocument) : box;
  if (scroller.clientWidth === 0 || scroller.clientHeight === 0) {
    return inside;
  }
  const scale = {
    x: (inside.right - inside.left) / scroller.clientWidth,
    y: (inside.bottom - inside.top) / scroller.clientHeight,
  };
  const left = inside.left - (scroller.scrollLeft + leftScrollRoom(scroller)) * scale.x;
  const top = inside.top - scroller.scrollTop * scale.y;
  return { left, top, right: left + scroller.scrollWidth * scale.x, bottom: top + scroller.scrollHeight * scale.y };
}

const isContainingBlockOfFixed = (style) =>
  style.transform !== 'none' ||
  style.perspective !== 'none' ||
  style.filter !== 'none' ||
  style.contain.split(' ').some((kind) => CONTAINS_FIXED.has(kind));

function isContainingBlockOf(position, style) {
  if (position === 'fixed') {
    return isContainingBlockOfFixed(style);
  }
  if (position === 'absolute') {
    return style.position !== 'static' || isContainingBlockOfFixed(style);
  }
  return true;
}

export const amongContentsOf = (box) => ({ doc: box.ownerDocument, first: box, position: 'static' });

export const asOwnBox = (element) => ({
  doc: element.ownerDocument,
  first: element.parentElement,
  position: styleOf(element).position,
});

function holdersOf({ doc, first, position }) {
  const boxes = [];
  let placed = position;
  for (let box = first; box && !isPage(box) && box !== doc.body; box = box.parentElement) {
    const style = styleOf(box);
    if (!isContainingBlockOf(placed, style)) {
      continue;
    }
    boxes.push({ box, style });
    placed = style.position;
  }
  return { boxes, scrollsWithPage: placed !== 'fixed' };
}

const isBetween = (value, low, high) => value >= low - HALF_PIXEL && value <= high + HALF_PIXEL;

export const isIn = (rect, { x, y }) => isBetween(x, rect.left, rect.right) && isBetween(y, rect.top, rect.bottom);

function isClippedBy({ box, style }, point) {
  const inside = insideOf(box);
  const isCutAcross = style.overflowX !== 'visible' && !isBetween(point.x, inside.left, inside.right);
  const isCutDown = style.overflowY !== 'visible' && !isBetween(point.y, inside.top, inside.bottom);
  return isCutAcross || isCutDown;
}

const isMarkingItsCut = ({ style }) => style.textOverflow !== 'clip' || style.webkitLineClamp !== 'none';

function cutBy({ box, style }, { left, top, right, bottom }) {
  const inside = insideOf(box);
  const across = (x) => (style.overflowX === 'visible' ? x : clamp(x, inside.left, inside.right));
  const down = (y) => (style.overflowY === 'visible' ? y : clamp(y, inside.top, inside.bottom));
  return new DOMRect(across(left), down(top), across(right) - across(left), down(bottom) - down(top));
}

// A box that marks its cut with "…" shows its words there, so what lies past the cut is at the mark.
export function asShown(lying, rect) {
  let shown = rect;
  for (const holder of holdersOf(lying).boxes) {
    shown = isMarkingItsCut(holder) ? cutBy(holder, shown) : shown;
  }
  return shown;
}

// The part of an element that no box around it cuts away.
export function asShownWithin(element) {
  const { boxes } = holdersOf(asOwnBox(element));
  let shown = element.getBoundingClientRect();
  for (const holder of boxes) {
    shown = cutBy(holder, shown);
  }
  return shown;
}

function inParentOf(frame, point) {
  const rect = frame.getBoundingClientRect();
  return { x: point.x + rect.left + frame.clientLeft, y: point.y + rect.top + frame.clientTop };
}

export const frameOffset = (frame) => inParentOf(frame, { x: 0, y: 0 });

export function isClipped(lying, point) {
  if (holdersOf(lying).boxes.some((holder) => isClippedBy(holder, point))) {
    return true;
  }
  const frame = frameOf(lying.doc);
  const isInOwnWindow = isIn(insideOf(lying.doc.documentElement), point);
  return frame !== null && (!isInOwnWindow || isClipped(asOwnBox(frame), inParentOf(frame, point)));
}

function scrollersOf(lying, overflows) {
  const { boxes, scrollsWithPage } = holdersOf(lying);
  const inner = boxes
    .map(({ box, style }) => ({ box, across: overflows.has(style.overflowX), down: overflows.has(style.overflowY) }))
    .filter(({ across, down }) => across || down);
  const hasOwnWindow = frameOf(lying.doc) !== null && scrollsWithPage;
  return hasOwnWindow ? [...inner, { box: scrollerOf(lying.doc), across: true, down: true }] : inner;
}

function centred({ at, low, high, margin }) {
  const isInside = at >= low + margin && at <= high - margin;
  return isInside ? 0 : at - (low + high) / 2;
}

function scrollToPoint({ box, across, down }, point, margin) {
  const inside = insideOf(box);
  const scale = scrollScale(box);
  const leftRoom = leftScrollRoom(box);
  const wanted = {
    x: across ? centred({ at: point.x, low: inside.left, high: inside.right, margin }) / scale.x : 0,
    y: down ? centred({ at: point.y, low: inside.top, high: inside.bottom, margin }) / scale.y : 0,
  };
  const before = { x: box.scrollLeft, y: box.scrollTop };
  box.scrollTo({
    left: clamp(before.x + wanted.x, -leftRoom, box.scrollWidth - box.clientWidth - leftRoom),
    top: clamp(before.y + wanted.y, 0, box.scrollHeight - box.clientHeight),
    behavior: 'instant',
  });
  return { x: (box.scrollLeft - before.x) * scale.x, y: (box.scrollTop - before.y) * scale.y };
}

export function scrollBoxesTo(lying, point, { overflows, margin }) {
  let at = point;
  let hasMoved = false;
  for (const scroller of scrollersOf(lying, overflows)) {
    const moved = scrollToPoint(scroller, at, margin);
    at = { x: at.x - moved.x, y: at.y - moved.y };
    hasMoved ||= moved.x !== 0 || moved.y !== 0;
  }
  const frame = frameOf(lying.doc);
  if (!frame) {
    return hasMoved;
  }
  const hasMovedOutside = scrollBoxesTo(asOwnBox(frame), inParentOf(frame, at), { overflows, margin });
  return hasMoved || hasMovedOutside;
}
