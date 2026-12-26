import blocks from './blocks.js';
import { newPositions } from './diff.js';

const BLOCKS = blocks.join(',');

const FNV_OFFSET = 0x81_1c_9d_c5;
const FNV_PRIME = 0x01_00_01_93;
const RADIX = 36;

const PARTS_LIMIT = 50_000;
const PART_LENGTH = 24;

const cleanStrings = (list) =>
  Array.isArray(list)
    ? list.slice(0, PARTS_LIMIT).map((item) => (typeof item === 'string' ? item.slice(0, PART_LENGTH) : ''))
    : [];

// A picture is what a version of the page is remembered by: its parts, each as a string, and which of them the page keeps
// changing by itself (moving), by what the file says there. A part that isn't in the file has nothing to go by.
export const cleanPicture = (picture) => ({
  parts: cleanStrings(picture?.parts),
  moving: cleanStrings(picture?.moving).filter((said) => said !== ''),
});

const blocksIn = (root) => [...root.body.querySelectorAll(BLOCKS)].filter((element) => !element.closest('svg svg'));

function fingerprint(text) {
  let hash = FNV_OFFSET;
  for (const character of text) {
    hash = Math.imul(hash ^ character.codePointAt(0), FNV_PRIME) >>> 0;
  }
  return hash.toString(RADIX);
}

// Leaves out window-sized properties, the box-shadow/outline fusen marks animate, and opacity: a page that fades in
// has another one at every look.
const LOOKS = [
  'color',
  'background-color',
  'background-image',
  'border-top-color',
  'font-family',
  'font-size',
  'font-weight',
  'font-style',
  'text-decoration-line',
  'text-transform',
  'display',
  'visibility',
  'fill',
  'stroke',
];

const lookOf = (element) => {
  const style = getComputedStyle(element);
  return LOOKS.map((name) => style.getPropertyValue(name)).join(';');
};

function looksOf(block) {
  const looks = [lookOf(block)];
  const walker = block.ownerDocument.createTreeWalker(block, NodeFilter.SHOW_ELEMENT, {
    acceptNode: (element) => (element.matches(BLOCKS) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  for (let element = walker.nextNode(); element; element = walker.nextNode()) {
    looks.push(lookOf(element));
  }
  return looks.join('|');
}

function textOf(element) {
  const content = element.tagName === 'IMG' ? element.getAttribute('src') : element.textContent;
  return (content ?? '').replaceAll(/\s+/g, ' ').trim();
}

// The parts the page's file has, in its order: what the file says there, and the element in that place now with its text.
// A script may have put another one there, or none. See Written in internal/overlay for the tree.
function placesIn(root, tree) {
  const places = [];
  const visit = (element, [, said, ...inner]) => {
    if (said) {
      places.push({ said: said.toString(RADIX), element, text: element ? textOf(element) : null });
    }
    for (const part of inner) {
      visit(element?.children[part[0]], part);
    }
  };
  visit(root.body, tree);
  return places;
}

// What each part shows (text), how it looks, and what the file says there (said), if the file has it at all.
export function readParts(root, tree) {
  const places = placesIn(root, tree);
  const saidIn = new Map(places.map(({ element, said }) => [element, said]));
  const parts = blocksIn(root).map((element) => ({
    element,
    text: fingerprint(`${element.tagName}:${textOf(element)}`),
    looks: fingerprint(looksOf(element)),
    said: saidIn.get(element) ?? '',
  }));
  return { parts, places };
}

const asString = ({ text, looks, said }) => [text, looks, said].join('.');

const partsOf = (picture) =>
  picture.parts.map((part) => {
    const [text, looks, said] = part.split('.', 3);
    return { text, looks, said };
  });

// Only what the file says tells whether a part that moves was edited: what it shows depends on when one looks.
const keysOf = (parts, moving) =>
  parts.map(({ text, looks, said }) => {
    const reads = moving.has(said) ? `file ${said}` : text;
    return `${reads}.${looks}`;
  });

// A part that reads otherwise now than when the page loaded was changed by the page itself, or by a click.
export function pictureOf(page, root, tree, moving) {
  const now = placesIn(root, tree);
  const moved = page.places.filter(({ text }, position) => now[position].text !== text);
  return {
    parts: page.parts.map((part) => asString(part)),
    moving: [...new Set([...moving, ...moved.map(({ said }) => said)])],
  };
}

export function changed(picture, page, moving) {
  const before = keysOf(partsOf(picture), moving);
  const added = newPositions(before, keysOf(page.parts, moving)).map((position) => page.parts[position].element);
  return added.filter((element) => added.every((other) => other === element || !element.contains(other)));
}

export function drift(picture, page, moving) {
  const before = keysOf(partsOf(picture), moving);
  const now = keysOf(page.parts, moving);
  return Math.max(newPositions(before, now).length, newPositions(now, before).length);
}

// Bump when a picture changes.
export const PICTURE_FORMAT = 4;

const snapshotKey = (pageId) => `fusen:snapshot:${PICTURE_FORMAT}:${pageId}`;

export function rememberPage(pageId, storage, picture) {
  storage?.setItem(snapshotKey(pageId), JSON.stringify(picture));
}

export function takeChanges(pageId, storage) {
  const saved = storage?.getItem(snapshotKey(pageId));
  if (!saved) {
    return null;
  }
  storage.removeItem(snapshotKey(pageId));
  return JSON.parse(saved);
}
