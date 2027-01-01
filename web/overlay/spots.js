import { findAgain, pointInGap } from './again.js';
import {
  anchorOfElement,
  anchorOfRange,
  elementOf,
  elementOfHit,
  inFrame,
  labelOf,
  lastLineRect,
  locate,
  locateIn,
} from './anchors.js';
import {
  amongContentsOf,
  areaOf,
  asOwnBox,
  asShown,
  clamp,
  hasArea,
  innerScale,
  insideOf,
  isClipped,
  isIn,
  styleOf,
} from './boxes.js';
import { fingerprint } from './changes.js';

const WORDS = new Intl.Segmenter(undefined, { granularity: 'word' });
const DRAWN = { opacityProperty: true, visibilityProperty: true };
const BESIDE_WORDS = { x: 4, y: 14 };

const share = (offset, size) => (size > 0 ? Number((offset / size).toFixed(4)) : 0);
const rounded = (value) => Number(value.toFixed(2));

const lyingOf = (hit) => (hit.range ? amongContentsOf(elementOf(hit.range.endContainer)) : asOwnBox(hit.element));

const boxOf = (hit) => asShown(lyingOf(hit), (hit.range ?? hit.element).getBoundingClientRect());

const isDrawn = (hit) =>
  elementOfHit(hit).checkVisibility(DRAWN) && (hit.range ?? hit.element).getClientRects().length > 0;

const distanceTo = (rect, x, y) =>
  Math.hypot(Math.max(rect.left - x, 0, x - rect.right), Math.max(rect.top - y, 0, y - rect.bottom));

const nearestRect = (hit, x, y) =>
  [...(hit.range ?? hit.element).getClientRects()]
    .filter((rect) => hasArea(rect))
    .toSorted((a, b) => distanceTo(a, x, y) - distanceTo(b, x, y))[0];

function reachOf(hit, x, y) {
  const rect = nearestRect(hit, x, y);
  return rect ? distanceTo(rect, x, y) : Infinity;
}

function isWhole(element) {
  const contents = element.ownerDocument.createRange();
  contents.selectNodeContents(element);
  return [...contents.getClientRects()].every((rect) => !hasArea(rect));
}

function textPiece(text, start = 0, end = text.data.length) {
  const range = text.ownerDocument.createRange();
  range.setStart(text, start);
  range.setEnd(text, end);
  return { range };
}

function wordsOf(text) {
  const words = [...WORDS.segment(text.data)].filter((part) => part.isWordLike);
  if (words.length > 0) {
    return words.map(({ index, segment }) => textPiece(text, index, index + segment.length));
  }
  const start = text.data.length - text.data.trimStart().length;
  return [textPiece(text, start, start + text.data.trim().length)];
}

const nearestWord = (text, x, y) => wordsOf(text).toSorted((a, b) => reachOf(a, x, y) - reachOf(b, x, y))[0];

const hasWords = (node) => node.nodeType === Node.TEXT_NODE && node.data.trim() !== '';

const hasOwnBox = (element) => styleOf(element).display !== 'contents';

function childrenOf(box) {
  const children = [];
  for (const node of box.childNodes) {
    if (hasWords(node)) {
      children.push(textPiece(node));
    } else if (node.nodeType === Node.ELEMENT_NODE && hasOwnBox(node)) {
      children.push({ element: node });
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      children.push(...childrenOf(node));
    }
  }
  return children;
}

const nearestPointOf = (rect, x, y) => ({ x: clamp(x, rect.left, rect.right), y: clamp(y, rect.top, rect.bottom) });

const isSeenAt = (child, rect, point) =>
  Boolean(rect) && isDrawn(child) && !isClipped(lyingOf(child), nearestPointOf(rect, point.x, point.y));

function seenChildrenOf(box, x, y) {
  return childrenOf(box)
    .map((child) => ({ child, rect: nearestRect(child, x, y) }))
    .filter(({ child, rect }) => isSeenAt(child, rect, { x, y }))
    .toSorted((a, b) => distanceTo(a.rect, x, y) - distanceTo(b.rect, x, y))
    .map(({ child }) => child);
}

function nearestIn(box, x, y) {
  let block = null;
  let piece = null;
  for (let inside = box; inside;) {
    const [child] = seenChildrenOf(inside, x, y);
    if (!child) {
      break;
    }
    block ??= child;
    piece = child.range ? nearestWord(child.range.startContainer, x, y) : child;
    inside = child.element && !isWhole(child.element) ? child.element : null;
  }
  return block ? { block, piece } : null;
}

function alongPiece(value, { low, length }, unit) {
  const on = clamp(value, low, low + length);
  return { of: 'piece', at: share(on - low, length), by: rounded((value - on) / unit) };
}

function measureOf(value, { box, block, piece }, unit) {
  const isBefore = value < block.low;
  const isAfter = value > block.low + block.length;
  if (!isBefore && !isAfter) {
    return alongPiece(value, piece, unit);
  }
  const edge = isAfter ? 1 : 0;
  const toBox = Math.abs(value - (box.low + edge * box.length));
  const toBlock = Math.abs(value - (block.low + edge * block.length));
  const of = toBox < toBlock ? 'box' : 'block';
  const from = of === 'box' ? box : block;
  return { of, at: edge, by: rounded((value - (from.low + edge * from.length)) / unit) };
}

const acrossOf = (rect) => ({ low: rect.left, length: rect.right - rect.left });
const downOf = (rect) => ({ low: rect.top, length: rect.bottom - rect.top });

function lengthsOf(box, block, piece) {
  const rects = { box: asShown(amongContentsOf(box), areaOf(box)), block: boxOf(block), piece: boxOf(piece) };
  return {
    across: { box: acrossOf(rects.box), block: acrossOf(rects.block), piece: acrossOf(rects.piece) },
    down: { box: downOf(rects.box), block: downOf(rects.block), piece: downOf(rects.piece) },
  };
}

const anchorOfPiece = (piece) => (piece.range ? anchorOfRange(piece.range) : anchorOfElement(piece.element));

function nearOf(box, x, y) {
  const found = nearestIn(box, x, y);
  const piece = found ? anchorOfPiece(found.piece) : null;
  if (!piece) {
    return null;
  }
  const lengths = lengthsOf(box, found.block, found.piece);
  const unit = innerScale(box);
  return { piece, across: measureOf(x, lengths.across, unit.x), down: measureOf(y, lengths.down, unit.y) };
}

export function spotAt(target, x, y, view) {
  const rect = boxOf({ element: target });
  const anchor = {
    ...anchorOfElement(target),
    said: saidOf({ element: target }),
    x: share(x - rect.left, rect.width),
    y: share(y - rect.top, rect.height),
  };
  const isAmongContents = !isWhole(target) && isIn(insideOf(target), { x, y });
  const near = isAmongContents ? nearOf(target, x, y) : null;
  return inFrame(near ? { ...anchor, near } : anchor, view);
}

// The piece of a box that was clicked. Its words are looked for in the box alone: the page may say them elsewhere too.
function nearIn(box, { piece }, index) {
  const near = piece.quote ? locateIn(box, piece) : locate(piece, index);
  const node = near && (near.range?.startContainer ?? near.element);
  return node && node !== box && box.contains(node) ? near : null;
}

// A thing is found by how it is remembered. A comment from before things were remembered is found by its words.
export function findSpot(anchor, known, index, page) {
  const hit = known.place ? findAgain(known, index, page) : locate(anchor, index);
  const near = hit?.element && !hit.gap && anchor.near ? nearIn(hit.element, anchor.near, index) : null;
  return near ? { ...hit, near } : hit;
}

// The box a thing takes in its window as it is shown. A removed thing takes the line it stood on.
export function boxOfThing(hit) {
  if (!hit.gap) {
    return boxOf(hit);
  }
  const { y, frame } = pointInGap(hit);
  const around = frame.getBoundingClientRect();
  return new DOMRect(around.left, y, around.width, 0);
}

const plain = (text) => text.replaceAll(/\s+/g, '');

// Where a picture's file is. A shared copy has the file itself in it, and the address the page gave it beside that.
function sourceOf(element) {
  return element.localName === 'img' ? (element.dataset.fusenSrc ?? element.getAttribute('src')) : '';
}

// A key of what a thing itself says, which is the same in a window of any width and in a shared copy: all of its text,
// and a picture's source. Selected words say themselves, whatever else their sentence says. A thing that is gone says
// nothing.
export function saidOf(hit) {
  if (hit.gap) {
    return '';
  }
  if (hit.range) {
    return fingerprint(plain(hit.range.toString()));
  }
  return fingerprint(`${plain(hit.element.textContent)} ${sourceOf(hit.element)}`);
}

// A thing says the same while its key is the one it had at the click. A comment from before that was kept has its label
// alone, which is cut short. Selected words say the same while the thing they are found in says them, also once it is
// found as a whole because it said something else in between.
function isSaidAsCommented(hit, anchor) {
  if (anchor.said) {
    return saidOf(hit) === anchor.said;
  }
  if (!anchor.quote) {
    return plain(labelOf(elementOfHit(hit))) === plain(anchor.text ?? '');
  }
  const says = hit.range ? hit.range.toString() : hit.element.textContent;
  return plain(says).includes(plain(anchor.quote));
}

// What a pin tells about its thing: that it is gone, that it may be the one beside it, or that it says something else
// than when the comment was made.
export function markOf(hit, anchor) {
  if (hit.gap) {
    return 'removed';
  }
  if (hit.isUnsure) {
    return 'unsure';
  }
  return isSaidAsCommented(hit, anchor) ? '' : 'changed';
}

function blockOf(box, piece) {
  let block = piece.range?.startContainer ?? piece.element;
  for (let node = block; node.parentNode !== box;) {
    node = node.parentNode;
    if (hasOwnBox(node)) {
      block = node;
    }
  }
  return block.nodeType === Node.TEXT_NODE ? textPiece(block) : { element: block };
}

function placeAlong(measure, lengths, unit) {
  const from = lengths[measure.of];
  const end = lengths.box.low + lengths.box.length;
  return clamp(from.low + measure.at * from.length + measure.by * unit, lengths.box.low, end);
}

function pointInContents(box, piece, near) {
  const lengths = lengthsOf(box, blockOf(box, piece), piece);
  const unit = innerScale(box);
  return { x: placeAlong(near.across, lengths.across, unit.x), y: placeAlong(near.down, lengths.down, unit.y) };
}

export function besideWords(range) {
  const line = asShown(lyingOf({ range }), lastLineRect(range));
  const middle = line.top + line.height / 2;
  return {
    x: line.right + BESIDE_WORDS.x,
    y: middle + BESIDE_WORDS.y,
    held: { x: line.left + line.width / 2, y: middle },
  };
}

function pointOf(hit, anchor) {
  if (hit.gap) {
    const { frame, ...held } = pointInGap(hit);
    return { ...held, held, lying: amongContentsOf(frame) };
  }
  if (hit.range) {
    return { ...besideWords(hit.range), lying: lyingOf(hit) };
  }
  if (hit.near && isDrawn(hit.near)) {
    const held = pointInContents(hit.element, hit.near, anchor.near);
    return { ...held, held, lying: amongContentsOf(hit.element) };
  }
  const box = boxOf(hit);
  const held = { x: box.left + (anchor.x ?? 0) * box.width, y: box.top + (anchor.y ?? 0) * box.height };
  return { ...held, held, lying: lyingOf(hit) };
}

export function sightOf(hit, anchor) {
  if (!isDrawn(hit)) {
    return { isDrawn: false, isSeen: false };
  }
  const point = pointOf(hit, anchor);
  return { ...point, isDrawn: true, isSeen: !isClipped(point.lying, point.held) };
}
