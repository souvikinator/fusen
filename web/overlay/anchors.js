const CONTEXT_CHARS = 40;
const LABEL_CHARS = 120;
const PIN_OFFSET = { x: 4, y: 14 };

const hasUniqueId = (element) =>
  element.id !== '' && element.ownerDocument.querySelectorAll(`#${CSS.escape(element.id)}`).length === 1;

function pathSegment(element) {
  const tag = element.tagName.toLowerCase();
  const className = [...element.classList].find((name) => !name.startsWith('fusen'));
  const sameTag = [...(element.parentElement?.children ?? [])].filter((sibling) => sibling.tagName === element.tagName);
  const nth = sameTag.length > 1 ? `:nth-of-type(${sameTag.indexOf(element) + 1})` : '';
  return `${tag}${className ? `.${CSS.escape(className)}` : ''}${nth}`;
}

export function cssPath(element) {
  const { body, documentElement } = element.ownerDocument;
  const segments = [];
  for (let node = element; node && node !== body && node !== documentElement; node = node.parentElement) {
    if (hasUniqueId(node)) {
      segments.unshift(`#${CSS.escape(node.id)}`);
      break;
    }
    segments.unshift(pathSegment(node));
  }
  return segments.join(' > ') || 'body';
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

function textIndex(doc) {
  const nodes = [];
  let text = '';
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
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
  return best?.at;
}

function locateQuote(anchor, index) {
  const quote = squash(anchor?.quote ?? '');
  if (quote === '') {
    return null;
  }
  const { text, at } = index.squashed;
  const found = bestQuoteOffset(text, {
    quote,
    prefix: squash(anchor.prefix ?? ''),
    suffix: squash(anchor.suffix ?? ''),
  });
  if (found === undefined) {
    return null;
  }
  const range = rangeAt(index, at[found], at[found + quote.length - 1] + 1);
  return range ? { range } : null;
}

function locateElement(anchor, doc) {
  const element = anchor?.selector ? queryOrNull(doc, anchor.selector) : null;
  return element ? { element } : null;
}

export const lastLineRect = (range) => [...range.getClientRects()].at(-1) ?? range.getBoundingClientRect();

export const besideText = (rect, offset) => ({
  x: rect.right + offset.x + scrollX + PIN_OFFSET.x,
  y: rect.top + offset.y + scrollY + rect.height / 2 + PIN_OFFSET.y,
});

const elementOf = (node) => (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement);

// checkVisibility also catches content-visibility: hidden, which is how a closed <details> hides its
// content while keeping its boxes, so getClientRects alone still finds them.
const elementOfHit = (hit) => hit.element ?? elementOf(hit.range.startContainer);

const locate = (anchor, view, index) => locateQuote(anchor, index) ?? locateElement(anchor, view.doc);

function isShown(hit) {
  return elementOfHit(hit).checkVisibility() && (hit.range ?? hit.element).getClientRects().length > 0;
}

// The element a comment is on, shown or not, so the page can be asked to show it.
export function targetOf(anchor, viewFor) {
  const view = viewFor(anchor?.frame);
  const hit = view ? locate(anchor, view, textIndex(view.doc)) : null;
  return hit ? elementOfHit(hit) : null;
}

function pinPoint({ hit, anchor, view }) {
  const offset = view.offset();
  if (hit.range) {
    return besideText(lastLineRect(hit.range), offset);
  }
  const rect = hit.element.getBoundingClientRect();
  return {
    x: rect.left + offset.x + scrollX + (anchor.x ?? 0) * rect.width,
    y: rect.top + offset.y + scrollY + (anchor.y ?? 0) * rect.height,
  };
}

const STUCK = new Set(['fixed', 'sticky']);
const isStuck = (element) =>
  element !== null && (STUCK.has(getComputedStyle(element).position) || isStuck(element.parentElement));

// A pin moves against the page as it scrolls when its element, or the frame it is in, sits in a fixed or sticky part.
// Only those pins are measured again on scroll: a sticky part only moves while it is stuck, and measuring finds that.
function placeThread(thread, view, index) {
  const hit = locate(thread.anchor, view, index);
  if (!hit || !isShown(hit)) {
    return null;
  }
  const placed = { thread, hit, anchor: thread.anchor, view, isMoving: isStuck(view.element ?? elementOfHit(hit)) };
  return { ...placed, point: pinPoint(placed) };
}

export function placeThreads(threads, viewFor) {
  const indexes = new Map();
  const indexOf = (doc) => indexes.get(doc) ?? indexes.set(doc, textIndex(doc)).get(doc);
  return threads
    .map((thread) => {
      const view = viewFor(thread.anchor?.frame);
      return view ? placeThread(thread, view, indexOf(view.doc)) : null;
    })
    .filter((placed) => placed !== null);
}

// followScroll measures again the pins that move as the page scrolls, and keeps the others.
export const followScroll = (placed) => placed.map((pin) => (pin.isMoving ? { ...pin, point: pinPoint(pin) } : pin));

const pieceOf = (node, range) =>
  node.data.slice(
    node === range.startContainer ? range.startOffset : 0,
    node === range.endContainer ? range.endOffset : node.data.length,
  );

function readableText(range) {
  const root = range.commonAncestorContainer;
  if (root.nodeType === Node.TEXT_NODE) {
    return range.toString();
  }
  let text = '';
  let block;
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const piece = range.intersectsNode(node) ? pieceOf(node, range) : '';
    if (piece === '') {
      continue;
    }
    const here = node.parentElement.closest(BLOCK);
    text += text === '' || here === block ? piece : `\n${piece}`;
    block = here;
  }
  return text;
}

const inFrame = (anchor, view) => (view.frame ? { ...anchor, frame: view.frame } : anchor);

export function anchorFromSelection(selection, view) {
  const range = selection.getRangeAt(0);
  const quote = readableText(range);
  if (!quote.trim()) {
    return null;
  }
  const { body } = view.doc;
  const before = view.doc.createRange();
  before.setStart(body, 0);
  before.setEnd(range.startContainer, range.startOffset);
  const after = view.doc.createRange();
  after.setStart(range.endContainer, range.endOffset);
  after.setEnd(body, body.childNodes.length);
  const container = range.commonAncestorContainer;
  const anchor = {
    quote,
    prefix: before.toString().slice(-CONTEXT_CHARS),
    suffix: after.toString().slice(0, CONTEXT_CHARS),
    selector: cssPath(container.nodeType === Node.ELEMENT_NODE ? container : container.parentElement),
  };
  return inFrame(anchor, view);
}

function ownText(element) {
  const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  let text = '';
  for (let node = walker.nextNode(); node && text.length < LABEL_CHARS; node = walker.nextNode()) {
    if (!node.parentElement.closest('script, style')) {
      text = `${text}${node.data}`.replaceAll(/\s+/g, ' ').trimStart();
    }
  }
  return text;
}

const fractionOf = (offset, size) => (size > 0 ? Number((offset / size).toFixed(4)) : 0);

export function anchorFromPoint(element, clientX, clientY, view) {
  const rect = element.getBoundingClientRect();
  const label = ownText(element) || element.getAttribute('alt') || element.getAttribute('aria-label') || '';
  const anchor = {
    selector: cssPath(element),
    text: label.trim().slice(0, LABEL_CHARS),
    x: fractionOf(clientX - rect.left, rect.width),
    y: fractionOf(clientY - rect.top, rect.height),
  };
  return inFrame(anchor, view);
}

export const quoteLabel = (quote) => `“${quote.trim().replaceAll(/\s+/g, ' ')}”`;
