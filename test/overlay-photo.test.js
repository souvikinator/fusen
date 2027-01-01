import assert from 'node:assert/strict';
import { test } from 'node:test';
import { showsIn } from '../web/overlay/changes.js';
import { areaAround, boxesInCopy, linesOf, marksIn, patchOf, widened } from '../web/overlay/photo.js';

const SIZES = { screen: { width: 1200, height: 800 }, page: { width: 1200, height: 5000 } };
const box = (x, y, width, height) => ({ x, y, width, height });

test('a small thing is photographed with the smallest photo around its middle', () => {
  const area = areaAround(box(500, 1000, 100, 40), { x: 550, y: 1020 }, SIZES);
  assert.deepEqual(area, box(290, 864, 520, 312));
});

test('a photo keeps room around its thing and stays inside the page', () => {
  assert.deepEqual(areaAround(box(0, 0, 600, 400), { x: 1, y: 1 }, SIZES), box(0, 0, 792, 592));
});

test('a thing longer than a screen is photographed around its pin', () => {
  const area = areaAround(box(100, 1000, 400, 3000), { x: 300, y: 2500 }, SIZES);
  assert.deepEqual([area.y, area.height], [2100, 800]);
});

test('the copy is a screen wider on each side, inside the page', () => {
  assert.deepEqual(widened(box(100, 2000, 520, 312), SIZES), box(0, 1200, 1200, 1912));
});

test('a box is a share of the photo, cut to what the photo shows', () => {
  const area = box(100, 100, 200, 100);
  const inside = box(150, 125, 50, 50);
  const lines = [box(100, 100, 100, 10), box(0, 0, 10, 10)];
  const whole = marksIn(area, { thing: inside });
  const cut = marksIn(area, { thing: box(50, 180, 100, 100), lines });
  const quarter = box(0.25, 0.25, 0.25, 0.5);
  const half = box(0, 0, 0.5, 0.1);
  assert.deepEqual(whole, { mark: quarter });
  assert.deepEqual(cut, { mark: box(0, 0.8, 0.25, 0.2), lines: [half] });
});

test('a gap has no height', () => {
  const { mark } = marksIn(box(0, 0, 400, 200), { thing: box(0, 100, 400, 0) });
  assert.deepEqual(mark, box(0, 0.5, 1, 0));
});

// A drawing 10 wide and 8 high with one solid patch in it.
function drawing(patch) {
  const data = new Uint8ClampedArray(10 * 8 * 4);
  for (let y = patch.y; y < patch.y + patch.height; y += 1) {
    for (let x = patch.x; x < patch.x + patch.width; x += 1) {
      data[(y * 10 + x) * 4 + 3] = 255;
    }
  }
  return { data, width: 10, height: 8 };
}

test('the patch is the whole painted box, in the copy', () => {
  const copy = { width: 8, height: 6 };
  const origin = { x: 1, y: 1 };
  const [small, whole, none] = [box(3, 2, 4, 3), box(0, 0, 10, 8), box(0, 0, 0, 0)].map((patch) => drawing(patch));
  assert.deepEqual(patchOf(small, origin, copy), box(2, 1, 4, 3));
  assert.deepEqual(patchOf(whole, origin, copy), box(0, 0, 8, 6));
  assert.equal(patchOf(none, origin, copy), null);
});

test('a thing that is the painted element is where the patch is', () => {
  const patch = box(12, 24, 100, 50);
  const boxes = { thing: box(10, 20, 100, 40) };
  assert.deepEqual(boxesInCopy(patch, { corner: { x: 10, y: 20 }, boxes, isThing: true }), { thing: patch });
});

test('words move by what the copy moved their element', () => {
  const boxes = { thing: box(20, 30, 40, 20), lines: [box(20, 30, 40, 10)] };
  const placed = boxesInCopy(box(13, 26, 300, 200), { corner: { x: 10, y: 20 }, boxes, isThing: false });
  assert.deepEqual(placed, { thing: box(23, 36, 40, 20), lines: [box(23, 36, 40, 10)] });
});

test('a corner beyond the copy tells no shift', () => {
  const boxes = { thing: box(20, 30, 40, 20) };
  const placed = boxesInCopy(box(0, 26, 300, 200), { corner: { x: -500, y: 20 }, boxes, isThing: false });
  assert.deepEqual(placed.thing, box(20, 36, 40, 20));
});

const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height });

test('selected words take one box on each line', () => {
  const lines = linesOf([rect(50, 0, 20, 10), rect(70, 1, 30, 10), rect(0, 20, 40, 10), rect(5, 5, 0, 0)]);
  assert.deepEqual(lines, [box(50, 0, 50, 11), box(0, 20, 40, 10)]);
});

const LINE = 20;

// A stand-in for the browser's own measuring of a run of letters: the drawn lines that hold any of them.
function rangeOver() {
  const ends = {};
  const held = () => ends.text.lines.filter((line) => line.from < ends.end && line.to > ends.start);
  return {
    setStart: (text, start) => Object.assign(ends, { text, start }),
    setEnd: (text, end) => Object.assign(ends, { end }),
    getClientRects: () => held(),
    getBoundingClientRect: () => {
      const lines = held();
      return lines.length > 0 ? { top: lines[0].top, bottom: lines.at(-1).top + LINE } : { top: 0, bottom: 0 };
    },
  };
}

// Words as a page draws them: one line under the other from a height on. A line of nothing but spaces is not drawn.
function drawn(lines, top) {
  const data = lines.join('');
  const placed = [];
  let from = 0;
  for (const words of lines) {
    if (words.trim() !== '') {
      placed.push({ from, to: from + words.length, top: top + placed.length * LINE });
    }
    from += words.length;
  }
  return { nodeType: 3, data, length: data.length, lines: placed, ownerDocument: { createRange: rangeOver } };
}

const within = (element) => [element, ...element.children.flatMap((child) => within(child))];

// An element of a page: the lines it says by itself, where it is, and what is in it.
function part(tagName, words, place, { children = [], look = '' } = {}) {
  const lines = [words].flat();
  const element = {
    tagName,
    look,
    children,
    childNodes: [drawn(lines, place[1]), ...children],
    textContent: [...lines, ...children.map((child) => child.textContent)].join(''),
    getAttribute: () => null,
    getBoundingClientRect: () => rect(...place),
    querySelectorAll: () => within(element).slice(1),
  };
  return element;
}

const pageOf = (...children) => {
  const body = part('BODY', '', [0, 0, 1200, 5000], { children });
  return { body: { ...body, querySelectorAll: () => within(body).slice(1) } };
};

Object.assign(globalThis, {
  scrollX: 0,
  scrollY: 0,
  Node: { TEXT_NODE: 3 },
  getComputedStyle: (element) => ({ getPropertyValue: () => element.look }),
});

const AREA = box(0, 0, 100, 100);
const HERE = [10, 10, 50, 20];
const NOTES = ['Note 1. ', 'Note 2. ', 'Note 3. ', 'Note 4. '];
const inside = (words, more) => part('DIV', words, HERE, more);
const outside = (words) => part('P', words, [10, 500, 50, 20]);
const around = (rest) => part('SECTION', '', [0, 0, 100, 900], { children: [inside('a'), outside(rest)] });
const bar = (width) => part('I', '', [10, 10, width, 8]);
const main = (height) => part('MAIN', '', [0, 0, 100, height]);
const notes = (lines) => part('P', lines, [0, 60, 100, lines.length * LINE]);
const notesAfterSpaces = (lines) => part('P', [`\n${' '.repeat(60)}`, ...lines], [0, -530, 100, 80]);
const withNote = (place, words) => NOTES.with(place, words);
const shown = (area, thing, ...beside) => showsIn(pageOf(thing, ...beside), [], { thing, area }, new Set());
const shows = (...parts) => shown(AREA, ...parts);
const beside = (words, look) => part('DIV', words, [10, 40, 50, 20], { look });
const pageWith = (thing) => ({ ...pageOf(thing), thing });
const holding = (words, look) => part('DIV', 'Took ', [10, 10, 80, 40], { children: [inside(words, { look })] });

test('what an area shows changes with the words in it, in any kind of element', () => {
  const before = shows(inside('840 ms'), outside('up 22%'));
  assert.notEqual(shows(inside('610 ms'), outside('up 22%')), before);
});

test('a neighbour in the area changes nothing, by its words or by its look', () => {
  const before = shows(inside('840 ms'), beside('210 ms', 'black'));
  assert.equal(shows(inside('840 ms'), beside('190 ms', 'black')), before);
  assert.equal(shows(inside('840 ms'), beside('210 ms', 'green')), before);
});

test('a word or a look of what the thing holds is the thing’s own', () => {
  const before = shows(holding('840 ms', 'black'));
  assert.notEqual(shows(holding('610 ms', 'black')), before);
  assert.notEqual(shows(holding('840 ms', 'green')), before);
});

test('what changes beside the area changes nothing', () => {
  const before = shows(inside('840 ms'), outside('up 22%'));
  assert.equal(shows(inside('840 ms'), outside('down 27%')), before);
});

test('a box around the area tells its own words, not those of what it holds outside', () => {
  assert.equal(shows(around('b')), shows(around('c')));
});

test('a new look shows, with the same words', () => {
  const before = shows(inside('610 ms', { look: 'black' }));
  assert.notEqual(shows(inside('610 ms', { look: 'green' })), before);
});

test('a thing that is all in the area shows its size, one that reaches out of it does not', () => {
  assert.notEqual(shows(bar(78)), shows(bar(46)));
  assert.equal(shows(main(900)), shows(main(1400)));
});

test('a thing that reaches out of the area tells only the words that lie in it', () => {
  const before = shows(notes(NOTES));
  const [changedBelow, changedIn] = [notes(withNote(3, 'Note 4? ')), notes(withNote(1, 'Note 2! '))];
  assert.equal(shows(changedBelow), before);
  assert.notEqual(shows(changedIn), before);
});

test('letters that are not drawn lie nowhere, wherever the page is scrolled to', (t) => {
  Object.assign(globalThis, { scrollY: 1000 });
  t.after(() => Object.assign(globalThis, { scrollY: 0 }));
  const lower = box(0, 500, 100, 100);
  const before = shown(lower, notesAfterSpaces(NOTES));
  const [changedAbove, changedIn] = [withNote(0, 'Note 1! '), withNote(2, 'Note 3! ')];
  assert.equal(shown(lower, notesAfterSpaces(changedAbove)), before);
  assert.notEqual(shown(lower, notesAfterSpaces(changedIn)), before);
});

test('where on the page the area is does not matter', () => {
  const lower = part('DIV', '840 ms', [10, 310, 50, 20]);
  assert.equal(shown(box(0, 300, 100, 100), lower), shows(inside('840 ms')));
});

test('a part that moves by itself tells only that it is there', () => {
  const tree = [0, 0, [0, 7]];
  const moving = new Set(['7']);
  const [one, other] = [pageWith(inside('10:01')), pageWith(inside('10:02'))];
  const keyOf = (page, known) => showsIn(page, tree, { thing: page.thing, area: AREA }, known);
  assert.equal(keyOf(one, moving), keyOf(other, moving));
  assert.notEqual(keyOf(one, new Set()), keyOf(other, new Set()));
});
