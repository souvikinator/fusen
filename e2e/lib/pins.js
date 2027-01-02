import { expect } from '@playwright/test';

const GIVE = 2;

function rectOfWord(element, word) {
  const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const start = node.data.indexOf(word);
    if (start !== -1) {
      const range = element.ownerDocument.createRange();
      range.setStart(node, start);
      range.setEnd(node, start + word.length);
      const { x, y, width, height } = range.getBoundingClientRect();
      return { x, y, width, height };
    }
  }
  throw new Error(`no “${word}” in the element`);
}

export const middleOf = (box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });

export const isIn = (point, box, give = GIVE) =>
  point.x >= box.x - give &&
  point.x <= box.x + box.width + give &&
  point.y >= box.y - give &&
  point.y <= box.y + box.height + give;

export function pinsOf(review) {
  const { page, frame } = review;

  const boxOf = (selector) => frame.locator(selector).boundingBox();

  const wordBox = async (selector, word) => {
    const shown = await page.locator('#fusen-page').boundingBox();
    const rect = await frame.locator(selector).evaluate(rectOfWord, word);
    return { ...rect, x: rect.x + shown.x, y: rect.y + shown.y };
  };

  const pointOf = async (number) => {
    const box = await review.pin(number).boundingBox();
    return { x: box.x, y: box.y + box.height };
  };

  const commentAt = async ({ x, y }, body) => {
    await review.tool('Comment (C)').click();
    await expect(frame.locator('html')).toHaveAttribute('data-fusen-mode', 'comment');
    await page.mouse.click(x, y);
    await review.send(body, 'Comment');
    await expect(review.card).toHaveCount(0);
    await page.mouse.move(1, 1);
    return review.thread(body);
  };

  // Selects words of one line by dragging over them, and comments on the selection.
  const commentOnWords = async (selector, words, body) => {
    await frame.locator(selector).scrollIntoViewIfNeeded();
    const box = await wordBox(selector, words);
    const line = box.y + box.height / 2;
    await page.mouse.move(box.x + 1, line);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width - 1, line, { steps: 5 });
    await page.mouse.up();
    await page.locator('.bubble').click();
    await review.send(body, 'Comment');
    await expect(review.card).toHaveCount(0);
    await page.mouse.move(1, 1);
    return review.thread(body);
  };

  const expectPinAt = (number, placeOf, give = GIVE) =>
    expect(async () => {
      const [point, place] = [await pointOf(number), await placeOf()];
      expect(Math.abs(point.x - place.x), `pin ${number} across`).toBeLessThanOrEqual(give);
      expect(Math.abs(point.y - place.y), `pin ${number} down`).toBeLessThanOrEqual(give);
    }).toPass();

  const expectPinIn = (number, placeOf, give = GIVE) =>
    expect(async () => {
      const [point, box] = [await pointOf(number), await placeOf()];
      expect(isIn(point, box, give), `pin ${number} at ${point.x},${point.y} is in ${JSON.stringify(box)}`).toBe(true);
    }).toPass();

  const pickFromList = async (body) => {
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: /^Comments/ }).click();
    await page.getByRole('dialog', { name: 'Comments' }).getByRole('button', { name: body }).click();
    await page.mouse.move(1, 1);
  };

  return { boxOf, wordBox, pointOf, commentAt, commentOnWords, expectPinAt, expectPinIn, pickFromList };
}
