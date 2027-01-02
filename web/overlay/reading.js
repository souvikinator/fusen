// A page as a list of what it says, in reading order: each run of text, and each thing without words. It depends on
// neither the window's width nor on what the page shows at the moment.
import { isCode } from './anchors.js';
import { fingerprint } from './changes.js';
import limits from './limits.js';

const squash = (text) => text.replaceAll(/\s+/g, '');
const lettersIn = (text) => text.replaceAll(/[^\p{L}]+/gu, '');

const nameOf = (element) =>
  element.getAttribute('aria-label') ??
  element.getAttribute('alt') ??
  element.getAttribute('placeholder') ??
  element.id;

const keyOfBlank = (element) => `<${element.localName}:${nameOf(element)}>`;

const isWorded = (node) => node.nodeType === Node.TEXT_NODE && node.data.trim() !== '';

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

// Where each piece starts in the text of all of them.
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

// The first place in a list from which a test holds, where it holds for all that follow: the list's length if for none.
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

// The piece that a letter of the text is in.
export const pieceAt = ({ worded, starts }, place) => worded[firstWhere(worded, (at) => starts[at] > place) - 1];

const isSaved = (item) =>
  Array.isArray(item) &&
  item.length === 3 &&
  typeof item[0] === 'string' &&
  typeof item[1] === 'boolean' &&
  typeof item[2] === 'boolean';

// Whether this is a list as readingFrom takes one. A list a guest sent may be anything.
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

// The pieces a page's file gives by itself, as a reading is saved: read without running it, every element the page's.
export function piecesOfFile(html) {
  const { body } = new DOMParser().parseFromString(html, 'text/html');
  return piecesIn(body, isAny).map(({ key, isBlank }) => [key, isBlank, false]);
}

// The check of a state of the page's source is the fingerprint of the reading its file gives.
export const fingerprintOf = (pieces) => fingerprint(JSON.stringify(pieces));

// A link has the check of the state its copy was packed from, if it was published with one.
export const checkOfCopy = (copy, source) => (copy.source === source ? copy.fileCheck : undefined);

export const isWithin = (value, kilobytes) =>
  new TextEncoder().encode(JSON.stringify(value)).length <= kilobytes * 1024;

// What goes to be saved with a place: the name of the reading where it is the one its state's check is of, and the
// pieces where it is not, or there is no check. Pieces too long to save are null: only a name is never too long.
export function asTravelling(pieces, check) {
  if (check && fingerprintOf(pieces) === check) {
    return { file: check };
  }
  return isWithin(pieces, limits.readingKilobytes) ? { reading: pieces } : null;
}

// The pieces a place names, if they are the ones the file gives.
export const piecesIfNamed = (ofFile, file) => (ofFile && fingerprintOf(ofFile) === file ? ofFile : null);

// What the file itself has is read apart from what a script draws, because only the second differs from screen to screen.
// isDrawn says that root is read with all it holds, as the box of something a script drew. The same element may be read
// both ways: a script can add to the body itself.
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

// The smallest element that holds all of them.
export function commonElement([first, ...others]) {
  let element = first;
  while (!isHoldingAll(element, others)) {
    element = element.parentElement;
  }
  return element;
}

// The pieces an element holds, as a stretch of the reading.
export function spanOf(reading, element) {
  const from = reading.pieces.findIndex((piece) => element.contains(piece.element));
  const to = reading.pieces.findLastIndex((piece) => element.contains(piece.element)) + 1;
  return from === -1 ? null : { from, to };
}

// Where a letter of the page stands in the text of the reading, if the reading has it.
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
