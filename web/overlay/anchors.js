const CONTEXT_CHARS = 40;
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

export const squash = (text) => text.replaceAll(/\s+/g, '');

function squashedOf(text) {
  const at = text
    .matchAll(/\S/g)
    .map((match) => match.index)
    .toArray();
  return { text: at.map((index) => text[index]).join(''), at };
}

export const isWorded = (node) => node.nodeType === Node.TEXT_NODE && node.data.trim() !== '';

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

// The words of a comment, looked for in one element only: where most of the text that was around them still is.
export function locateIn(element, anchor) {
  const quote = squash(anchor?.quote ?? '');
  if (quote === '') {
    return null;
  }
  const index = textIndex(element.ownerDocument, element);
  const { text, at } = index.squashed;
  const beside = { prefix: squash(anchor.prefix ?? ''), suffix: squash(anchor.suffix ?? '') };
  const found = bestQuoteOffset(text, { quote, ...beside });
  const range = found ? rangeAt(index, at[found.at], at[found.at + quote.length - 1] + 1) : null;
  return range ? { range } : null;
}

export const lastLineRect = (range) => [...range.getClientRects()].at(-1) ?? range.getBoundingClientRect();

export const elementOfHit = (hit) => hit.element ?? elementOf(hit.range.startContainer);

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

function labelOf(element) {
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
  };
}

export const quoteLabel = (quote) => `“${quote.trim().replaceAll(/\s+/g, ' ')}”`;
