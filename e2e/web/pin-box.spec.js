import { middleOf, pinsOf } from '../lib/pins.js';
import { expect, test } from '../lib/web-fixtures.js';

const report = (notice = '') => `<!doctype html><title>Draft</title>
<style>
  body { margin: 24px; font: 16px/24px system-ui; }
  #fold { height: 0; overflow: hidden; transition: height 0.3s; background: #fe9; }
  #fold.open { height: 160px; }
  .tall { height: 3000px; }
  #banner { position: sticky; top: 0; margin: 0; background: #eee; }
  #label { display: inline-block; margin: 0; }
  #label.sliding { animation: slide 4s linear infinite alternate; }
  @keyframes slide { to { transform: translateX(400px); } }
</style>
<p id="banner">Draft of the monthly report.</p>
<div id="notice">${notice}</div>
<div id="fold"></div>
<p id="cost">Four thousand requests a day cost us nine dollars.</p>
<p id="label">Still loading the totals.</p>
<p id="next">Ask the data team before the next deploy.</p>
<div class="tall"></div>`;

const NOTICE = '<div style="height: 120px">Numbers are from Monday.</div>';

async function openReport(site, page) {
  site.write('report.html', report());
  const review = await site.open('report.html');
  const pins = pinsOf(review);
  const draft = page.locator('.pin.draft');
  const box = review.card.getByRole('textbox', { name: 'Comment' });

  const moveTo = async (selector, word) => {
    const at = await pins.wordBox(selector, word);
    await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
    await page.mouse.move(1, 1);
  };
  const startOn = async (selector, word) => {
    await review.tool('Comment (C)').click();
    await expect(review.frame.locator('html')).toHaveAttribute('data-fusen-mode', 'comment');
    await moveTo(selector, word);
    await expect(box).toBeFocused();
  };
  const gapTo = async (selector, word) => {
    const [pin, card, at] = [
      await draft.boundingBox(),
      await review.card.boundingBox(),
      await pins.wordBox(selector, word),
    ];
    return {
      across: Math.round(pin.x - at.x),
      down: Math.round(pin.y + pin.height - at.y),
      card: Math.round(card.x - pin.x - pin.width),
    };
  };
  const expectGap = (selector, word, gap) => expect.poll(() => gapTo(selector, word)).toEqual(gap);
  const setFold = async (isOpen) => {
    const fold = review.frame.locator('#fold');
    await fold.evaluate((element, on) => element.classList.toggle('open', on), isOpen);
    await expect(fold).toHaveCSS('height', isOpen ? '160px' : '0px');
  };
  return { review, pins, draft, box, startOn, moveTo, gapTo, expectGap, setFold };
}

function expectSameSpot(box, before) {
  expect(Math.abs(box.x - before.x), 'how far the box moved across').toBeLessThan(1);
  expect(Math.abs(box.y - before.y), 'how far the box moved down').toBeLessThan(1);
}

test('a comment being written stays with its word when the page shifts', async ({ site, page }) => {
  const { review, box, startOn, moveTo, gapTo, expectGap, setFold } = await openReport(site, page);
  await startOn('#cost', 'requests');
  await box.pressSequentially('Is this ');
  const gap = await gapTo('#cost', 'requests');

  await setFold(true);
  await expectGap('#cost', 'requests', gap);
  await expect(box).toBeFocused();
  await box.pressSequentially('right?');
  await expect(box).toHaveValue('Is this right?');

  const whoSees = review.card.getByRole('button', { name: 'Who sees it' });
  await whoSees.focus();
  await setFold(false);
  await expectGap('#cost', 'requests', gap);
  await expect(whoSees).toBeFocused();

  await moveTo('#next', 'data');
  await expect(box).toBeFocused();
  const moved = await gapTo('#next', 'data');
  await setFold(true);
  await expectGap('#next', 'data', moved);
  await expect(box).toHaveValue('Is this right?');
});

test('a comment being written on selected text stays with it, and only a posted one marks the text', async ({
  site,
  page,
}) => {
  const { review, box, gapTo, expectGap, setFold } = await openReport(site, page);
  const marked = () => review.frame.locator('body').evaluate(() => CSS.highlights.get('fusen').size);
  await review.frame.locator('#cost').click({ clickCount: 3 });
  await page.getByRole('button', { name: 'Comment', exact: true }).click();
  await box.fill('Which plan?');
  const gap = await gapTo('#cost', 'nine');

  await setFold(true);
  await expectGap('#cost', 'nine', gap);
  expect(await marked()).toBe(0);

  await review.send('Which plan?', 'Comment');
  await expect(review.pins).toHaveCount(1);
  await expect.poll(marked).toBe(1);
});

test('a comment being written keeps its word and its text when the page is edited', async ({ site, page }) => {
  const { review, box, startOn, gapTo, expectGap } = await openReport(site, page);
  await startOn('#cost', 'requests');
  await box.fill('Is this right?');
  const gap = await gapTo('#cost', 'requests');

  site.write('report.html', report(NOTICE));

  await expect(review.frame.locator('#notice')).toContainText('Monday');
  await expectGap('#cost', 'requests', gap);
  await expect(box).toHaveValue('Is this right?');
});

test('a comment being written stays put while its spot is hidden, and finds it again', async ({ site, page }) => {
  const { review, draft, box, startOn, gapTo, expectGap, setFold } = await openReport(site, page);
  await startOn('#cost', 'requests');
  await box.fill('Is this right?');
  const gap = await gapTo('#cost', 'requests');
  await setFold(true);
  await expectGap('#cost', 'requests', gap);
  const before = await draft.boundingBox();

  const cost = review.frame.locator('#cost');
  await cost.evaluate((element) => element.toggleAttribute('hidden', true));
  await expect(cost).toBeHidden();
  await expect(box).toHaveValue('Is this right?');
  expect(await draft.boundingBox()).toEqual(before);

  await setFold(false);
  await cost.evaluate((element) => element.toggleAttribute('hidden', false));
  await expectGap('#cost', 'requests', gap);
});

test('the box of a comment being written holds still while its spot keeps moving', async ({ site, page }) => {
  const { review, pins, draft, box, startOn, gapTo } = await openReport(site, page);
  await startOn('#label', 'totals');
  const gap = await gapTo('#label', 'totals');
  const label = review.frame.locator('#label');
  const before = await review.card.boundingBox();

  await label.evaluate((element) => element.classList.add('sliding'));
  const slidTo = (ms) => label.evaluate((element, time) => element.getAnimations()[0].currentTime >= time, ms);
  for (const ms of [500, 1000, 1500]) {
    await expect.poll(() => slidTo(ms), { intervals: [50] }).toBe(true);
    expectSameSpot(await review.card.boundingBox(), before);
    const earlier = await pins.wordBox('#label', 'totals');
    const pin = await draft.boundingBox();
    const later = await pins.wordBox('#label', 'totals');
    const spot = pin.x - gap.across;
    expect(spot, 'the pin is not behind its word').toBeGreaterThan(earlier.x - 20);
    expect(spot, 'the pin is not ahead of its word').toBeLessThan(later.x + 20);
  }
  await review.send('Which totals?', 'Comment');

  await expect(box).toHaveCount(0);
  await expect(review.pins).toHaveCount(1);
});

test('a comment being written on a sticky part stays on it while the page scrolls', async ({ site, page }) => {
  const { review, box, startOn, gapTo, expectGap } = await openReport(site, page);
  await startOn('#banner', 'monthly');
  await box.fill('Which month?');
  const gap = await gapTo('#banner', 'monthly');
  const html = review.frame.locator('html');
  const scrolled = () => html.evaluate((element) => element.scrollTop);

  await html.evaluate((element) => {
    const step = () => {
      element.scrollTop += 8;
      if (element.scrollTop < 1600) {
        globalThis.requestAnimationFrame(step);
      }
    };
    globalThis.requestAnimationFrame(step);
  });
  await expect.poll(scrolled, { intervals: [50] }).toBeGreaterThan(300);
  const midway = await gapTo('#banner', 'monthly');
  expect(await scrolled(), 'the page is still scrolling').toBeLessThan(1600);
  expect(Math.abs(midway.down - gap.down), 'how far the pin is from its word midway').toBeLessThan(40);

  await expect.poll(scrolled).toBe(1600);
  await expectGap('#banner', 'monthly', gap);
  await expect(box).toHaveValue('Which month?');
});

test('the open box of a posted comment holds still while its spot keeps moving, and goes to it at rest', async ({
  site,
  page,
}) => {
  const { review, startOn, pins } = await openReport(site, page);
  await startOn('#label', 'totals');
  await review.send('Which totals?', 'Comment');
  await review.pin(1).click();
  await page.mouse.move(1, 1);
  const label = review.frame.locator('#label');
  const fromMiddleOfPin = async () => {
    const [card, pin] = [await review.card.boundingBox(), await review.pin(1).boundingBox()];
    return Math.round(card.x - middleOf(pin).x);
  };
  await expect.poll(fromMiddleOfPin).toBe(24);
  const before = await review.card.boundingBox();

  await label.evaluate((element) => element.classList.add('sliding'));
  const slidTo = (ms) => label.evaluate((element, time) => element.getAnimations()[0].currentTime >= time, ms);
  await expect.poll(() => slidTo(1500), { intervals: [50] }).toBe(true);
  expectSameSpot(await review.card.boundingBox(), before);
  const pin = await pins.pointOf(1);
  expect(pin.x, 'the pin rides along').toBeGreaterThan(before.x + 60);
  await review.card.getByRole('textbox').fill('The last ones');
  await review.card.locator('.ract button').first().click();
  await page.mouse.move(1, 1);
  await expect(review.card).toContainText('The last ones');

  await label.evaluate((element) => element.getAnimations()[0].pause());
  await expect.poll(fromMiddleOfPin).toBe(24);
});
