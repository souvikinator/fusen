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
