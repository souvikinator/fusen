// A page as a list of what it says, in reading order: each run of text, and each thing without words. It depends on
// neither the window's width nor on what the page shows at the moment.
import { isCode, isWorded, squash } from './anchors.js';
import { fingerprint } from './changes.js';
import limits from './limits.js';

const lettersIn = (text) => text.replaceAll(/[^\p{L}]+/gu, '');

const nameOf = (element) =>
  element.getAttribute('aria-label') ??
  element.getAttribute('alt') ??
  element.getAttribute('placeholder') ??
  element.id;

const keyOfBlank = (element) => `<${element.localName}:${nameOf(element)}>`;

function piecesIn(root, isMine) {
  const pieces = [];
  const isEmpty = (element) =>
    [...element.childNodes].every((node) =>
      node.nodeType === Node.ELEMENT_NODE ? !isMine(node) || isCode(node) : !isWorded(node),
    );
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const element = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
    if (!isMine(element) || isCode(element)) {
      continue;
    }
    if (isWorded(node)) {
      const last = pieces.at(-1);
      if (last?.nodes.at(-1)?.nextSibling === node) {
        last.nodes.push(node);
        last.key += squash(node.data);
      } else {
        pieces.push({ key: squash(node.data), element, nodes: [node], isBlank: false });
      }
    } else if (node === element && isEmpty(element)) {
      pieces.push({ key: keyOfBlank(element), element, nodes: [], isBlank: true });
    }
  }
  return pieces;
}

export function asReading(pieces) {
  const starts = [];
  let text = '';
  for (const { key, isBlank } of pieces) {
    starts.push(text.length);
    text += isBlank ? '' : key;
  }
  const times = Map.groupBy(pieces.keys(), (at) => pieces[at].key);
  return {
    pieces,
    starts,
    text,
    times,
    worded: pieces
      .keys()
      .filter((at) => !pieces[at].isBlank)
      .toArray(),
    letters: new Set(pieces.filter(({ isBlank }) => !isBlank).map(({ key }) => lettersIn(key))),
  };
}

export function firstWhere(list, holds) {
  let [low, high] = [0, list.length];
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (holds(list[middle])) {
      high = middle;
    } else {
      low = middle + 1;
    }
  }
  return low;
}

export const pieceAt = ({ worded, starts }, place) => worded[firstWhere(worded, (at) => starts[at] > place) - 1];

const isSaved = (item) =>
  Array.isArray(item) &&
  item.length === 3 &&
  typeof item[0] === 'string' &&
  typeof item[1] === 'boolean' &&
  typeof item[2] === 'boolean';

// A list a guest sent may be anything.
export const isReading = (pieces) => Array.isArray(pieces) && pieces.every((item) => isSaved(item));

const saved = new WeakMap();

// The reading a saved list of [key, isBlank, isDrawn] stands for. It has no elements: the page it was of is gone.
export function readingFrom(pieces) {
  if (!saved.has(pieces)) {
    saved.set(pieces, asReading(pieces.map(([key, isBlank, isDrawn]) => ({ key, isBlank, isDrawn }))));
  }
  return saved.get(pieces);
}

export const letters = ({ key, isBlank }) => (isBlank ? '' : lettersIn(key));

const read = new WeakMap();

const isAny = () => true;

// Parsed without running any of it, so every element is the page's own.
export function piecesOfFile(html) {
  const { body } = new DOMParser().parseFromString(html, 'text/html');
  return piecesIn(body, isAny).map(({ key, isBlank }) => [key, isBlank, false]);
}

export const fingerprintOf = (pieces) => fingerprint(JSON.stringify(pieces));

export const checkOfCopy = (copy, source) => (copy.source === source ? copy.fileCheck : undefined);

export const isWithin = (value, kilobytes) =>
  new TextEncoder().encode(JSON.stringify(value)).length <= kilobytes * 1024;

// A reading that its file gives goes by its name alone, which is never too long to save.
export function asTravelling(pieces, check) {
  if (check && fingerprintOf(pieces) === check) {
    return { file: check };
  }
  return isWithin(pieces, limits.readingKilobytes) ? { reading: pieces } : null;
}

export const piecesIfNamed = (ofFile, file) => (ofFile && fingerprintOf(ofFile) === file ? ofFile : null);

// What the file itself has is read apart from what a script draws, because only the second differs from screen to
// screen.
export function readingOf(index, root, { isDrawn, isWritten }) {
  const readings = read.get(index) ?? read.set(index, { drawn: new Map(), written: new Map() }).get(index);
  const ofKind = isDrawn ? readings.drawn : readings.written;
  if (!ofKind.has(root)) {
    const pieces = piecesIn(root, isDrawn ? isAny : isWritten);
    ofKind.set(root, asReading(pieces.map((piece) => ({ ...piece, isDrawn: !isWritten(piece.element) }))));
  }
  return ofKind.get(root);
}

export const isIn = (span, at) => span.from <= at && at < span.to;

const isHoldingAll = (element, others) => others.every((other) => element.contains(other));

export function commonElement([first, ...others]) {
  let element = first;
  while (!isHoldingAll(element, others)) {
    element = element.parentElement;
  }
  return element;
}

export function spanOf(reading, element) {
  const from = reading.pieces.findIndex((piece) => element.contains(piece.element));
  const to = reading.pieces.findLastIndex((piece) => element.contains(piece.element)) + 1;
  return from === -1 ? null : { from, to };
}

export function placeIn(reading, { node, offset }) {
  const at = reading.pieces.findIndex(({ nodes }) => nodes.includes(node));
  if (at === -1) {
    return null;
  }
  const { nodes } = reading.pieces[at];
  const earlier = nodes.slice(0, nodes.indexOf(node)).map(({ data }) => data);
  return reading.starts[at] + squash([...earlier, node.data.slice(0, offset)].join('')).length;
}

export function rangeIn(reading, start, end) {
  const pointAt = (place) => {
    const at = pieceAt(reading, place);
    let left = place - reading.starts[at];
    const { nodes } = reading.pieces[at];
    for (const node of nodes) {
      for (const { index } of node.data.matchAll(/\S/g)) {
        if (left === 0) {
          return { node, offset: index };
        }
        left -= 1;
      }
    }
    return null;
  };
  const [first, last] = [pointAt(start), pointAt(end - 1)];
  const range = first.node.ownerDocument.createRange();
  range.setStart(first.node, first.offset);
  range.setEnd(last.node, last.offset + 1);
  return range;
}
