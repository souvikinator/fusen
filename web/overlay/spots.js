import { anchorOfElement, anchorOfRange, elementOf, elementOfHit, inFrame, lastLineRect, locate } from './anchors.js';
import {
  amongContentsOf,
  areaOf,
  asOwnBox,
  clamp,
  hasArea,
  innerScale,
  insideOf,
  isClipped,
  isIn,
  styleOf,
} from './boxes.js';

const WORDS = new Intl.Segmenter(undefined, { granularity: 'word' });
const DRAWN = { opacityProperty: true, visibilityProperty: true };
const BESIDE_WORDS = { x: 4, y: 14 };

const boxOf = (hit) => (hit.range ?? hit.element).getBoundingClientRect();
const share = (offset, size) => (size > 0 ? Number((offset / size).toFixed(4)) : 0);
const rounded = (value) => Number(value.toFixed(2));

const lyingOf = (hit) => (hit.range ? amongContentsOf(elementOf(hit.range.endContainer)) : asOwnBox(hit.element));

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
  const rects = { box: areaOf(box), block: boxOf(block), piece: boxOf(piece) };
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
  const rect = target.getBoundingClientRect();
  const anchor = {
    ...anchorOfElement(target),
    x: share(x - rect.left, rect.width),
    y: share(y - rect.top, rect.height),
  };
  const isAmongContents = !isWhole(target) && isIn(insideOf(target), { x, y });
  const near = isAmongContents ? nearOf(target, x, y) : null;
  return inFrame(near ? { ...anchor, near } : anchor, view);
}

export function findSpot(anchor, index) {
  const hit = locate(anchor, index);
  if (!hit?.element || !anchor?.near) {
    return hit;
  }
  const near = locate(anchor.near.piece, index);
  const node = near?.range?.startContainer ?? near?.element;
  const isInside = Boolean(node) && node !== hit.element && hit.element.contains(node);
  return isInside ? { ...hit, near } : hit;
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
  const line = lastLineRect(range);
  const middle = line.top + line.height / 2;
  return {
    x: line.right + BESIDE_WORDS.x,
    y: middle + BESIDE_WORDS.y,
    held: { x: line.left + line.width / 2, y: middle },
  };
}

function pointOf(hit, anchor) {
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
