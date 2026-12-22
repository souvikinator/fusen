import { newPositions } from './diff.js';

const BLOCKS = 'h1,h2,h3,h4,h5,h6,p,li,dt,dd,td,th,pre,blockquote,figcaption,caption,summary,label,button,img,svg';

const FNV_OFFSET = 0x81_1c_9d_c5;
const FNV_PRIME = 0x01_00_01_93;
const RADIX = 36;

const KEYS_LIMIT = 50_000;
const KEY_LENGTH = 16;

export const cleanKeys = (keys) =>
  Array.isArray(keys)
    ? keys.slice(0, KEYS_LIMIT).map((key) => (typeof key === 'string' ? key.slice(0, KEY_LENGTH) : ''))
    : [];

const blocksIn = (root) => [...root.body.querySelectorAll(BLOCKS)].filter((element) => !element.closest('svg svg'));

function fingerprint(text) {
  let hash = FNV_OFFSET;
  for (const character of text) {
    hash = Math.imul(hash ^ character.codePointAt(0), FNV_PRIME) >>> 0;
  }
  return hash.toString(RADIX);
}

// Leaves out window-sized properties and the box-shadow/outline fusen marks animate.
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
  'opacity',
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

function keyOf(element) {
  const content = element.tagName === 'IMG' ? element.getAttribute('src') : element.textContent;
  return fingerprint(`${element.tagName}:${(content ?? '').replaceAll(/\s+/g, ' ').trim()}:${looksOf(element)}`);
}

export function readBlocks(root) {
  const elements = blocksIn(root);
  return { elements, keys: elements.map((element) => keyOf(element)) };
}

export const blockKeys = (root) => readBlocks(root).keys;

export function changed(baseline, page) {
  const added = newPositions(baseline, page.keys).map((position) => page.elements[position]);
  return added.filter((element) => added.every((other) => other === element || !element.contains(other)));
}

export const drift = (baseline, keys) =>
  Math.max(newPositions(baseline, keys).length, newPositions(keys, baseline).length);

// Bump when keyOf changes.
export const KEYS_FORMAT = 2;

const snapshotKey = (pageId) => `fusen:snapshot:${KEYS_FORMAT}:${pageId}`;

export function rememberPage(pageId, storage) {
  storage?.setItem(snapshotKey(pageId), JSON.stringify(blockKeys(document)));
}

export function takeChanges(pageId, storage) {
  const saved = storage?.getItem(snapshotKey(pageId));
  if (!saved) {
    return null;
  }
  storage.removeItem(snapshotKey(pageId));
  return JSON.parse(saved);
}
