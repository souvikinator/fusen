const CONTEXT_CHARS = 40;
// How much of the text beside a rewritten spot has to be the same still, spaces aside.
const BESIDE_CHARS = 20;
const LABEL_CHARS = 120;

const hasUniqueId = (element) =>
  element.id !== '' && element.ownerDocument.querySelectorAll(`#${CSS.escape(element.id)}`).length === 1;

function pathSegment(element, countOf) {
  const tag = element.tagName.toLowerCase();
  const className = [...element.classList].find((name) => !name.startsWith('fusen'));
  const sameTag = [...(element.parentElement?.children ?? [])].filter((sibling) => sibling.tagName === element.tagName);
  const nth = sameTag.length > 1 ? countOf(sameTag.indexOf(element) + 1, sameTag.length) : '';
  return `${tag}${className ? `.${CSS.escape(className)}` : ''}${nth}`;
}

const fromStart = (position) => `:nth-of-type(${position})`;

// Counted from both ends, a path stops matching once an element beside one of its steps is added or removed. Counted
// from the start alone, it would match the element that took a removed one's place.
const fromBothEnds = (position, total) => `:nth-of-type(${position}):nth-last-of-type(${total - position + 1})`;

export function cssPath(element, countOf = fromStart) {
  const { body, documentElement } = element.ownerDocument;
  const segments = [];
  for (let node = element; node && node !== body && node !== documentElement; node = node.parentElement) {
    if (hasUniqueId(node)) {
      segments.unshift(`#${CSS.escape(node.id)}`);
      break;
    }
    segments.unshift(pathSegment(node, countOf));
  }
  return segments.join(' > ') || (element === documentElement ? ':root' : 'body');
}

export function queryOrNull(doc, selector) {
  try {
    return doc.querySelector(selector);
  } catch (error) {
    if (error.name !== 'SyntaxError') {
      throw error;
    }
    return null;
  }
}

const BLOCK =
  'address,article,aside,blockquote,caption,dd,div,dl,dt,figcaption,footer,h1,h2,h3,h4,h5,h6,header,li,main,nav,ol,p,pre,section,summary,table,td,th,tr,ul';

const squash = (text) => text.replaceAll(/\s+/g, '');

function squashedOf(text) {
  const at = text
    .matchAll(/\S/g)
    .map((match) => match.index)
    .toArray();
  return { text: at.map((index) => text[index]).join(''), at };
}

// A page's code is text to the browser, but nobody reads it there.
export const isCode = (element) => Boolean(element?.closest('script, style, template, noscript'));

export function textIndex(doc, root = doc.body) {
  const nodes = [];
  let text = '';
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    nodes.push({ node, start: text.length });
    text += node.data;
  }
  return { doc, nodes, text, squashed: squashedOf(text) };
}

function rangeAt(index, start, end) {
  const first = index.nodes.find((entry) => entry.start <= start && start < entry.start + entry.node.data.length);
  const last = index.nodes.find((entry) => entry.start < end && end <= entry.start + entry.node.data.length);
  if (!first || !last) {
    return null;
  }
  const range = index.doc.createRange();
  range.setStart(first.node, start - first.start);
  range.setEnd(last.node, end - last.start);
  return range;
}

function commonPrefixLength(a, b) {
  let length = 0;
  while (length < a.length && length < b.length && a[length] === b[length]) {
    length++;
  }
  return length;
}

const reversed = (text) => [...text].toReversed().join('');
const commonSuffixLength = (a, b) => commonPrefixLength(reversed(a), reversed(b));

function bestQuoteOffset(text, { quote, prefix = '', suffix = '' }) {
  let best;
  for (let at = text.indexOf(quote); at !== -1; at = text.indexOf(quote, at + 1)) {
    const before = text.slice(Math.max(0, at - prefix.length), at);
    const after = text.slice(at + quote.length, at + quote.length + suffix.length);
    const score = commonSuffixLength(before, prefix) + commonPrefixLength(after, suffix);
    if (!best || score > best.score) {
      best = { at, score };
    }
  }
  return best;
}

export const elementOf = (node) => (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement);

const elementAt = (anchor, doc) => (anchor?.selector ? queryOrNull(doc, anchor.selector) : null);

function locateQuote(anchor, index, leastSame = 0) {
  const quote = squash(anchor?.quote ?? '');
  if (quote === '') {
    return null;
  }
  const { text, at } = index.squashed;
  const prefix = squash(anchor.prefix ?? '');
  const suffix = squash(anchor.suffix ?? '');
  const found = bestQuoteOffset(text, { quote, prefix, suffix });
  const range = found ? rangeAt(index, at[found.at], at[found.at + quote.length - 1] + 1) : null;
  if (!range) {
    return null;
  }
  const isWhereItWas = Boolean(elementAt(anchor, index.doc)?.contains(range.startContainer));
  const saved = quote.length + prefix.length + suffix.length;
  const same = quote.length + found.score;
  return isWhereItWas || same >= Math.min(leastSame, saved) ? { range } : null;
}

// Text of the element's own, not of a block inside it.
function hasOwnText(element) {
  const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const block = node.parentElement.closest(BLOCK);
    if (node.data.trim() !== '' && (block === null || block.contains(element))) {
      return true;
    }
  }
  return false;
}

const isLabelled = (element, anchor) =>
  labelOf(element) === anchor.text && (!anchor.tag || element.localName === anchor.tag);

// A clicked element is found by its label, as quoted text is by its words: first where it was, then where it moved to.
function locateLabel(anchor, index) {
  if (!anchor?.text) {
    return null;
  }
  const there = elementAt(anchor, index.doc);
  if (there && isLabelled(there, anchor)) {
    return { element: there };
  }
  const words = locateQuote({ ...anchor, quote: anchor.text }, index);
  for (let element = words && elementOf(words.range.startContainer); element; element = element.parentElement) {
    if (isLabelled(element, anchor)) {
      return { element };
    }
  }
  return null;
}

// Where the text that was right before the spot ends now, and where the text that was right after it starts. Either is
// null when that text changed too, or is on the page more than once.
function edgesOf(anchor, { squashed: { text } }) {
  const placeOf = (part) => (part !== '' && text.indexOf(part) === text.lastIndexOf(part) ? text.indexOf(part) : -1);
  const prefix = squash(anchor?.prefix ?? '').slice(-BESIDE_CHARS);
  const before = placeOf(prefix);
  const after = placeOf(squash(anchor?.suffix ?? '').slice(0, BESIDE_CHARS));
  return { start: before === -1 ? null : before + prefix.length, end: after === -1 ? null : after };
}

// What stands now between the text that was before the spot and the text that was after it: the spot, rewritten. With
// nothing between them, the spot was removed.
function locateBetween(anchor, index) {
  const { at } = index.squashed;
  const { start, end } = edgesOf(anchor, index);
  const isApart = start !== null && end !== null && start < end;
  const range = isApart ? rangeAt(index, at[start], at[end - 1] + 1) : null;
  if (!range) {
    return null;
  }
  return anchor.quote ? { range } : { element: elementOf(range.commonAncestorContainer) };
}

// The element in the spot's place, when nothing says it is another one. Text that was beside the spot and is still on
// the page has to touch it. A quote's element has to have text of its own: one that only holds other blocks doesn't say
// which of them the quote was in.
function locateElement(anchor, index) {
  const element = elementAt(anchor, index.doc);
  if (!element || (anchor.quote && !hasOwnText(element))) {
    return null;
  }
  const before = index.doc.createRange();
  before.setStart(index.doc.body, 0);
  before.setEndBefore(element);
  const from = squash(before.toString()).length;
  const to = from + squash(element.textContent).length;
  const { start, end } = edgesOf(anchor, index);
  const isTouching = [start, end].every((edge) => edge === null || (from <= edge && edge <= to));
  return isTouching ? { element } : null;
}

export const lastLineRect = (range) => [...range.getClientRects()].at(-1) ?? range.getBoundingClientRect();

export const elementOfHit = (hit) => hit.element ?? elementOf(hit.range.startContainer);

// The words of a comment, looked for in one element only.
export const locateIn = (element, anchor) => locateQuote(anchor, textIndex(element.ownerDocument, element));

// A comment stays with its spot by what the spot says, then by the text around it, then by its place among the page's
// elements. A spot none of them finds is gone from the page.
export const locate = (anchor, index) =>
  locateQuote(anchor, index, BESIDE_CHARS) ??
  locateLabel(anchor, index) ??
  locateBetween(anchor, index) ??
  locateElement(anchor, index);

const pieceOf = (node, range) =>
  node.data.slice(
    node === range.startContainer ? range.startOffset : 0,
    node === range.endContainer ? range.endOffset : node.data.length,
  );

function piecesIn(range) {
  const root = range.commonAncestorContainer;
  if (root.nodeType === Node.TEXT_NODE) {
    return [{ node: root, piece: range.toString() }];
  }
  const pieces = [];
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const piece = range.intersectsNode(node) ? pieceOf(node, range) : '';
    if (piece !== '') {
      pieces.push({ node, piece });
    }
  }
  return pieces;
}

function readableText(pieces) {
  let text = '';
  let block;
  for (const { node, piece } of pieces) {
    const here = node.parentElement.closest(BLOCK);
    text += text === '' || here === block ? piece : `\n${piece}`;
    block = here;
  }
  return text;
}

// The element around the words of a selection. A triple click also takes in the start of the next block, which has none
// of the words.
function elementAround(pieces) {
  const worded = pieces.filter(({ piece }) => piece.trim() !== '');
  const { node } = worded[0];
  const range = node.ownerDocument.createRange();
  range.setStart(node, 0);
  range.setEnd(worded.at(-1).node, 0);
  return elementOf(range.commonAncestorContainer);
}

function textAround(range) {
  const doc = range.startContainer.ownerDocument;
  const before = doc.createRange();
  before.setStart(doc.body, 0);
  before.setEnd(range.startContainer, range.startOffset);
  const after = doc.createRange();
  after.setStart(range.endContainer, range.endOffset);
  after.setEnd(doc.body, doc.body.childNodes.length);
  return { prefix: before.toString().slice(-CONTEXT_CHARS), suffix: after.toString().slice(0, CONTEXT_CHARS) };
}

export const placeOf = (element) => cssPath(element, fromBothEnds);

export const inFrame = (anchor, view) => (view.frame ? { ...anchor, frame: view.frame } : anchor);

export function anchorOfRange(range) {
  const pieces = piecesIn(range);
  const quote = readableText(pieces);
  return quote.trim() ? { quote, ...textAround(range), selector: cssPath(elementAround(pieces), fromBothEnds) } : null;
}

export function anchorFromSelection(selection, view) {
  const quoted = anchorOfRange(selection.getRangeAt(0));
  return quoted && inFrame(quoted, view);
}

function ownText(element) {
  const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  let text = '';
  for (let node = walker.nextNode(); node && text.length < LABEL_CHARS; node = walker.nextNode()) {
    if (!isCode(node.parentElement)) {
      text = `${text}${node.data}`.replaceAll(/\s+/g, ' ').trimStart();
    }
  }
  return text;
}

export function labelOf(element) {
  const label = ownText(element) || element.getAttribute('alt') || element.getAttribute('aria-label') || '';
  return label.trim().slice(0, LABEL_CHARS);
}

export function anchorOfElement(element) {
  const around = element.ownerDocument.createRange();
  around.selectNodeContents(element);
  return {
    ...textAround(around),
    selector: cssPath(element, fromBothEnds),
    text: labelOf(element),
    tag: element.localName,
  };
}

export const quoteLabel = (quote) => `“${quote.trim().replaceAll(/\s+/g, ' ')}”`;
