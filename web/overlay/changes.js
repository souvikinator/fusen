import blocks from './blocks.js';
import { newPositions } from './diff.js';

const BLOCKS = blocks.join(',');

const FNV_OFFSET = 0x81_1c_9d_c5;
const FNV_PRIME = 0x01_00_01_93;
const RADIX = 36;

const KEYS_LIMIT = 50_000;
const KEY_LENGTH = 16;

const cleanKeys = (keys) =>
  Array.isArray(keys)
    ? keys.slice(0, KEYS_LIMIT).map((key) => (typeof key === 'string' ? key.slice(0, KEY_LENGTH) : ''))
    : [];

// A picture is what a version of the page is remembered by: a key for what each part shows, one for what the file says
// in each part it has (none if nothing on the page can change by itself), and which parts did change (moving).
export const cleanPicture = (picture) => ({
  keys: cleanKeys(picture?.keys),
  fileKeys: cleanKeys(picture?.fileKeys),
  moving: cleanKeys(picture?.moving).filter((said) => said !== ''),
});

const blocksIn = (root) => [...root.body.querySelectorAll(BLOCKS)].filter((element) => !element.closest('svg svg'));

export function fingerprint(text) {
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

// Each element the page's file has, in its order, with the one in that place now and what the file says there. A script
// may have put another one there, or none. See Written in internal/overlay for the tree.
function* partsOf(element, part) {
  yield { element, said: part[1] };
  for (const inner of part.slice(2)) {
    yield* partsOf(element?.children[inner[0]], inner);
  }
}

// The parts changes are marked on, with their text now.
function placesIn(root, tree) {
  return partsOf(root.body, tree)
    .filter(({ said }) => said)
    .map(({ said, element }) => ({ said: said.toString(RADIX), element, text: element ? textOf(element) : null }))
    .toArray();
}

const allIn = (root) => [root.body, ...root.body.querySelectorAll('*')];

// Tells the elements the page's file has from those added to it. Its root is always its own. A page without scripts of
// its own has no tree: its file has what is in it now, as it has just loaded. What comes later is somebody else's, like
// a helper of a browser extension, and no part of the page. A page it frames is a file of its own.
export function writtenBy(root, tree) {
  const inBody = tree.length === 0 ? allIn(root) : partsOf(root.body, tree).map(({ element }) => element);
  const written = new Set([root.documentElement, ...inBody]);
  return (element) => element.ownerDocument !== root || written.has(element);
}

// Each part with a key for what it shows and one for what the file says there (said is empty if the file doesn't have it).
export function readParts(root, tree) {
  const places = placesIn(root, tree);
  const saidIn = new Map(places.map(({ element, said }) => [element, said]));
  const parts = blocksIn(root).map((element) => {
    const looks = looksOf(element);
    const said = saidIn.get(element) ?? '';
    const key = fingerprint(`${element.tagName}:${textOf(element)}:${looks}`);
    return { element, said, key, fileKey: fingerprint(`${said}:${looks}`) };
  });
  return { parts, places };
}

// How many of the first numbers up to a limit a test holds for, when it holds for none after the first it fails for.
function countWhile(limit, holds) {
  let [low, high] = [0, limit];
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (holds(middle)) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }
  return low;
}

// The letters of a run of words that lie between two heights of the screen. Words run down the page, so the letters
// above are the first ones and those below the last ones, and halving finds where each ends. Letters that are not
// drawn, like the spaces between lines of the file, lie nowhere and so count with either.
function lettersBetween(text, top, bottom) {
  const range = text.ownerDocument.createRange();
  const isBeyond = (start, end, isOut) => {
    range.setStart(text, start);
    range.setEnd(text, end);
    return range.getClientRects().length === 0 || isOut(range.getBoundingClientRect());
  };
  const above = countWhile(text.length, (count) => isBeyond(0, count, (box) => box.bottom <= top));
  const below = countWhile(text.length - above, (count) =>
    isBeyond(text.length - count, text.length, (box) => box.top >= bottom),
  );
  return text.data.slice(above, text.length - below);
}

// What an element says by itself in a stretch of the page, without the elements in it. A picture says where it is from.
function wordsOf(element, area) {
  if (element.tagName === 'IMG') {
    return element.getAttribute('src') ?? '';
  }
  const [top, bottom] = [area.y - scrollY, area.y + area.height - scrollY];
  const words = [...element.childNodes]
    .filter((node) => node.nodeType === Node.TEXT_NODE)
    .map((text) => lettersBetween(text, top, bottom));
  return words.join(' ').replaceAll(/\s+/g, ' ').trim();
}

// How an element lies in a stretch of the page, given in the page's own coordinates: not at all, or wholly or not.
function lieOf(element, area) {
  const rect = element.getBoundingClientRect();
  const [left, top] = [rect.left + scrollX, rect.top + scrollY];
  const [right, bottom] = [left + rect.width, top + rect.height];
  const [areaRight, areaBottom] = [area.x + area.width, area.y + area.height];
  const isIn =
    rect.width > 0 && rect.height > 0 && left < areaRight && right > area.x && top < areaBottom && bottom > area.y;
  if (!isIn) {
    return null;
  }
  const isWhole = left >= area.x && right <= areaRight && top >= area.y && bottom <= areaBottom;
  return { element, size: isWhole ? `${Math.round(rect.width)}x${Math.round(rect.height)}` : '' };
}

// The key of what a stretch of the page shows now: every element that lies in it, by its tag, its own words there and
// its looks, and by its size if all of it is there. So what changes beside the stretch changes nothing, also in a thing
// that reaches out of it, and it does not matter where on the page the stretch is. A part the page moves by itself
// tells only that it is there.
export function showsIn(root, tree, area, moving) {
  const saidIn = new Map(placesIn(root, tree).map(({ element, said }) => [element, said]));
  const keys = [root.body, ...root.body.querySelectorAll('*')]
    .map((element) => lieOf(element, area))
    .filter(Boolean)
    .map(({ element, size }) =>
      moving.has(saidIn.get(element))
        ? element.tagName
        : [element.tagName, wordsOf(element, area), lookOf(element), size].join(':'),
    );
  return fingerprint(keys.join('|'));
}

// What reads otherwise now than when the page loaded was changed by the page itself, or by a click.
export function movedSince({ places }, root, tree) {
  const now = placesIn(root, tree);
  return places.filter(({ text }, position) => now[position].text !== text).map(({ said }) => said);
}

const inFile = (parts) => parts.filter(({ said }) => said !== '');

// A part that moves has an empty key: what it showed by chance must not match what another version shows.
export const pictureOf = ({ parts }, moving) => ({
  keys: parts.map(({ said, key }) => (moving.has(said) ? '' : key)),
  fileKeys: inFile(parts).map(({ fileKey }) => fileKey),
  moving: [...moving],
});

const newAmong = (parts, before, now) => new Set(newPositions(before, now).map((position) => parts[position]));

// What a part that moves shows depends on when one looks, so only what the file says there tells whether it is new.
function newParts(picture, page, moving) {
  const now = pictureOf(page, moving);
  const newToSee = newAmong(page.parts, picture.keys, now.keys);
  const newInFile = newAmong(inFile(page.parts), picture.fileKeys, now.fileKeys);
  return page.parts.filter((part) => (moving.has(part.said) ? newInFile : newToSee).has(part));
}

export function changed(picture, page, moving) {
  const added = newParts(picture, page, moving).map(({ element }) => element);
  // In page order what an element contains comes right after it, so the next one tells.
  return added.filter((element, position) => !element.contains(added[position + 1] ?? null));
}

// How many parts differ, one way or the other: those new here, or those gone from the picture if they are more.
export function drift(picture, page, moving) {
  const added = newParts(picture, page, moving).length;
  const gone = picture.keys.length - (page.parts.length - added);
  return Math.max(added, gone);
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
