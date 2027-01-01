import assert from 'node:assert/strict';
import { test } from 'node:test';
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
