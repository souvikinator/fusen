// Opening a comment from the list when its pin is somewhere else on the page.
import { expect, test } from '../lib/web-fixtures.js';

const page = ({ css = '', html }) => `<!doctype html><title>Long report</title>
<style>body{margin:0;font:16px/1.6 system-ui} p,section{margin:0;padding:24px 40px} .tall{height:2400px} ${css}</style>${html}`;

const REPORT = page({
  html: `<p id="first">Latency went up.</p><div class="tall"></div><p id="middle">In the middle.</p>
<div class="tall"></div><p id="last">The last words of the page.</p>`,
});

const SLIDES = page({
  css: 'html{scroll-snap-type:y mandatory} section{box-sizing:border-box;height:100vh;scroll-snap-align:start}',
  html: '<section>One</section><section>Two</section><section>Three<p id="low" style="margin-top:55vh">Low on it.</p></section>',
});

const LONG = 'A comment long enough to make its card tall. '.repeat(12).trim();

async function commentOn(site, html, selector) {
  site.write('report.html', html);
  const review = await site.open('report.html');
  // At the start of the line: the end of the page lies under the toolbar in the middle.
  await review.leave(LONG, { on: selector, at: { x: 0.05, y: 0.5 }, mode: 'Comment' });
  await review.open();
  await expect(review.frame.locator('body')).toBeVisible();
  // Its pin is off the screen, so nothing on screen says that the page has the comment; the list does.
  await expect(review.pins).toHaveCount(1);
  return review;
}

const pickFromList = async (review) => {
  await review.page.getByRole('button', { name: /^Comments/ }).click();
  await review.page.locator('.citem').click();
};

// Notes, for every frame the browser paints, how far the open card is from its pin. Both are measured where they are laid
// out, so the pin's flash and the card's opening don't count as moving.
const watchCard = (review) =>
  review.page.locator('.pins').evaluateHandle((layer) => {
    const gaps = [];
    const look = () => {
      const card = layer.querySelector('.pop');
      const pin = layer.querySelector('.pin');
      if (card && pin) {
        gaps.push(card.offsetTop - pin.offsetTop);
      }
      globalThis.requestAnimationFrame(look);
    };
    look();
    return gaps;
  });

const isStill = async (review) => {
  const before = await review.scrolledTo();
  await review.page.waitForTimeout(150);
  return (await review.scrolledTo()) === before;
};

async function expectInView(review) {
  const card = await review.card.boundingBox();
  const bar = await review.page.locator('.toolbar').boundingBox();
  expect(card.y, 'the card starts on the screen').toBeGreaterThanOrEqual(0);
  expect(card.y + card.height, 'the card ends above the toolbar').toBeLessThanOrEqual(bar.y + 1);
}

async function expectBesidePin(watched) {
  const gaps = await watched.jsonValue();
  expect(gaps.length, 'the card was on the page while it scrolled').toBeGreaterThan(5);
  expect([...new Set(gaps)], 'the card is beside its pin in every frame').toHaveLength(1);
}

for (const [where, selector] of [
  ['in the middle of the page', '#middle'],
  ['at the very end of the page, which can’t scroll far enough to centre it', '#last'],
]) {
  test(`a comment picked from the list comes along with its pin: ${where}`, async ({ site }) => {
    const review = await commentOn(site, REPORT, selector);
    const watched = await watchCard(review);
    await pickFromList(review);
    await expect(review.pin(1)).toBeInViewport();
    await expect.poll(() => isStill(review)).toBe(true);

    await expectBesidePin(watched);
    await expectInView(review);
  });
}

test('when the page stops somewhere else, the card is placed for where it stopped', async ({ site }) => {
  const review = await commentOn(site, SLIDES, '#low');
  await pickFromList(review);
  await expect(review.pin(1)).toBeInViewport();
  await expect.poll(() => isStill(review)).toBe(true);
  const { height } = review.page.viewportSize();
  expect(await review.scrolledTo(), 'the page snapped to the slide').toBe(2 * height);
  await expectInView(review);
});

// Chrome says that the wheel's scroll ended, but the page goes on to the pin.
test('turning the wheel on the way there leaves the card beside its pin', async ({ site }) => {
  const review = await commentOn(site, REPORT, '#last');
  const watched = await watchCard(review);
  await pickFromList(review);
  await expect.poll(review.scrolledTo).toBeGreaterThan(200);
  await review.page.mouse.move(300, 300);
  await review.page.mouse.wheel(0, -200);
  await expect.poll(() => isStill(review)).toBe(true);
  await expectBesidePin(watched);
  await expectInView(review);
});
