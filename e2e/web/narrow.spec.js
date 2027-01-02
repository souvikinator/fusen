import { expect, test } from '../lib/web-fixtures.js';

const PAGE = `<!doctype html><title>Latency RCA</title>
<style>body{font:16px/1.6 system-ui;margin:40px}.gap{height:900px}.tall{height:1600px}</style>
<p id="first">Latency went up.</p><div class="gap"></div><p id="low">Low on the page.</p><div class="tall"></div>`;

function report(site) {
  site.write('report.html', PAGE);
  return site.open('report.html');
}

const twoFrames = () =>
  new Promise((resolve) => {
    globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(resolve));
  });

test('in a narrow window, everything stays inside it and above the toolbar', async ({ site, page }) => {
  await page.setViewportSize({ width: 760, height: 800 });
  const review = await report(site);
  const inWindow = async (locator) => {
    const box = await locator.boundingBox();
    const view = page.viewportSize();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(view.width);
    expect(box.y + box.height).toBeLessThanOrEqual(view.height);
  };
  const buttons = await page.locator('.toolbar button').all();
  for (const button of buttons) {
    await inWindow(button);
  }
  await review.tool('Comment (C)').click();
  await expect(review.frame.locator('html')).toHaveAttribute('data-fusen-mode', 'comment');
  // Left of the toasts, which sit over the middle of the page's foot and take their own clicks.
  const besideToasts = 100;
  for (const [x, y] of [
    [720, 300],
    [besideToasts, 650],
  ]) {
    await page.mouse.click(x, y);
    await inWindow(review.card);
    await review.card.getByRole('button', { name: 'Cancel' }).click();
    await expect(review.card).toHaveCount(0);
  }

  await page.setViewportSize({ width: 680, height: 640 });
  const toolbar = page.locator('.toolbar');
  // The toolbar and the toasts above it move a moment after the window's size changes.
  await expect
    .poll(async () => {
      const bar = await toolbar.boundingBox();
      return bar.y + bar.height;
    })
    .toBeLessThan(640);
  const aboveBar = () =>
    expect
      .poll(async () => {
        const card = await review.card.boundingBox();
        const bar = await toolbar.boundingBox();
        return card.y >= 0 && card.y + card.height <= bar.y + 0.5;
      })
      .toBe(true);
  await page.mouse.click(besideToasts, 500);
  await aboveBar();
  await review.card.getByRole('textbox').fill('A note low on the page');
  await review.card.getByRole('textbox').press('Enter');
  await review.pin(1).click();
  await aboveBar();
});

test('tabbing to a pin off the screen scrolls the page to it', async ({ site, page }) => {
  const review = await report(site);
  await review.leave('Top', { on: '#first', mode: 'Comment' });
  await review.leave('Low', { on: '#low', mode: 'Comment' });
  await review.open();
  await expect(review.pins).toHaveCount(2);
  const top = async (number) => {
    const box = await review.pin(number).boundingBox();
    return box.y;
  };
  const bar = await page.locator('.toolbar').boundingBox();
  const start = { first: await top(1), low: await top(2) };
  expect(start.low, 'the second pin is below the fold').toBeGreaterThan(800);

  await review.pin(1).focus();
  await page.keyboard.press('Tab');
  await expect(review.pin(2)).toBeFocused();
  await expect(review.pin(2)).toBeInViewport();
  await expect.poll(() => top(2)).toBeLessThan(bar.y - 28);
  expect(await page.locator('.pins').evaluate((layer) => layer.scrollTop), 'the pins never scroll by themselves').toBe(
    0,
  );
  await expect.poll(async () => Math.abs(start.first - (await review.scrolledTo()) - (await top(1)))).toBeLessThan(2);

  await page.mouse.move(600, 400);
  await page.mouse.wheel(0, 5000);
  await expect.poll(() => top(1)).toBeLessThan(0);
  await review.pin(2).focus();
  await page.keyboard.press('Shift+Tab');
  await expect(review.pin(1)).toBeFocused();
  await expect(review.pin(1)).toBeInViewport();
  // The scroll is smooth: moving the page before it ends would be undone by what is left of it.
  await expect.poll(review.scrolledTo).toBe(0);

  // A pin just above the toolbar is in view already: clicking it leaves the page where it is.
  const wanted = bar.y - 40;
  await review.frame.locator('body').evaluate((_body, y) => globalThis.scrollTo(0, y), start.low - wanted);
  await expect.poll(async () => Math.abs((await top(2)) - wanted)).toBeLessThanOrEqual(2);
  const before = await review.scrolledTo();
  await review.pin(2).click();
  await expect(review.card).toBeVisible();
  // A scroll the click started would be under way two frames later.
  await page.evaluate(twoFrames);
  expect(await review.scrolledTo()).toBe(before);
});
