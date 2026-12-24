import { expect, test } from '../lib/web-fixtures.js';

const PAGE = `<!doctype html><title>Latency RCA</title>
<style>body{font:16px/1.6 system-ui;margin:40px}.tall{height:1600px}</style>
<h1 id="title">Latency RCA</h1><p id="first">The p99 latency spiked after the deploy.</p><p class="tall">Long section.</p>`;

test('leave a comment by clicking the page, and its pin stays with the text', async ({ site, page }) => {
  site.write('report.html', PAGE);
  const review = await site.open('report.html');
  const paragraph = review.frame.locator('#first');
  const box = review.card.getByRole('textbox', { name: 'Comment' });
  const send = review.card.getByRole('button', { name: 'Comment', exact: true });

  await review.tool('Comment (C)').click();
  await expect(review.tool('Comment (C)')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('Click anywhere on the page')).toBeVisible();
  await expect(review.frame.locator('html')).toHaveAttribute('data-fusen-mode', 'comment');
  await paragraph.click({ position: { x: 40, y: 8 } });

  await expect(box).toBeFocused();
  // The border is the box's only focus mark, in the colour of the text.
  await expect(box).toHaveCSS('outline-style', 'none');
  const ink = await page.locator('.ui').evaluate((ui) => globalThis.getComputedStyle(ui).color);
  await expect(box).toHaveCSS('border-top-color', ink);
  await expect(send).toBeDisabled();
  await box.pressSequentially('Show p95 too');
  await expect(send).toBeEnabled();
  const before = await box.boundingBox();
  await box.press('Shift+Enter');
  await box.press('Shift+Enter');
  await box.press('Shift+Enter');
  await expect(box).toHaveValue('Show p95 too\n\n\n');
  const after = await box.boundingBox();
  expect(after.height).toBeGreaterThan(before.height);
  await box.press('Enter');

  await expect(review.pins).toHaveCount(1);
  await expect(review.card).toHaveCount(0);
  const [stored] = await review.threads();
  expect(stored).toMatchObject({ body: 'Show p95 too', status: 'posted' });
  expect(stored.sentAt).toBeFalsy();
  expect(stored.anchor.selector).toContain('first');

  const text = await paragraph.boundingBox();
  const pin = await review.pin(1).boundingBox();
  expect(Math.abs(pin.x - (text.x + 40))).toBeLessThan(40);
  expect(Math.abs(pin.y + 28 - (text.y + 8))).toBeLessThan(40);
  await page.mouse.move(600, 400);
  await page.mouse.wheel(0, 300);
  await expect.poll(review.scrolledTo).toBe(300);
  await expect
    .poll(async () => {
      const moved = await review.pin(1).boundingBox();
      return Math.abs(pin.y - moved.y - 300);
    })
    .toBeLessThanOrEqual(2);
  await page.mouse.wheel(0, -300);

  // Your own comment can be deleted on its message, not from the header, and it has no agent label.
  await review.pin(1).click();
  await expect(review.card.getByRole('button', { name: 'Delete message' })).toHaveCount(1);
  await expect(review.card.getByRole('button', { name: 'Delete', exact: true })).toHaveCount(0);
  await expect(review.card.locator('.label')).toHaveCount(0);
});

test('a script on the page cannot move a comment box that is open', async ({ site }) => {
  site.write(
    'report.html',
    `${PAGE}<button onclick="parent.postMessage({ fusen: 'pin', anchor: { quote: 'fake' }, x: 600, y: 500 }, '*')">Fake</button>`,
  );
  const review = await site.open('report.html');
  await review.tool('Comment (C)').click();
  await expect(review.frame.locator('html')).toHaveAttribute('data-fusen-mode', 'comment');
  await review.frame.locator('#first').click();
  const box = review.card.getByRole('textbox', { name: 'Comment' });
  await box.fill('Mine');

  await review.frame.getByRole('button', { name: 'Fake' }).evaluate((button) => button.click());
  await box.press('Enter');

  await expect(review.pins).toHaveCount(1);
  const [stored] = await review.threads();
  expect(stored.anchor.selector).toContain('first');
});

test('the menu of who sees it stays on screen, wherever its card is', async ({ site, page }) => {
  site.write('report.html', `${PAGE}<p id="last">The end.</p>`);
  const review = await site.open('report.html');
  const menu = page.getByRole('menu').filter({ has: page.getByRole('menuitemradio') });
  const arrow = review.card.getByRole('button', { name: 'Who sees it' });
  const opened = async () => {
    await arrow.click();
    await expect(menu).toBeVisible();
    return { menu: await menu.boundingBox(), arrow: await arrow.boundingBox() };
  };
  const comment = async (on) => {
    await review.tool('Comment (C)').click();
    await expect(review.frame.locator('html')).toHaveAttribute('data-fusen-mode', 'comment');
    await review.frame.locator(on).click();
    await expect(review.card).toBeVisible();
  };

  await comment('#title');
  const high = await opened();
  expect(high.menu.y).toBeGreaterThanOrEqual(high.arrow.y + high.arrow.height);
  expect(high.menu.y + high.menu.height).toBeLessThanOrEqual(page.viewportSize().height);
  await menu.getByRole('menuitemradio', { name: /^Ask agent privately/ }).click();
  await review.card.getByRole('textbox').fill('From the top');
  await review.card.getByRole('button', { name: 'Ask privately' }).click();
  await expect(review.pin(1)).toBeVisible();
  await expect(review.card).toHaveCount(0);

  await comment('#last');
  const low = await opened();
  expect(low.menu.y).toBeGreaterThanOrEqual(0);
  expect(low.menu.y + low.menu.height).toBeLessThanOrEqual(low.arrow.y);
});

test('ask about selected text, choosing who sees it with the keyboard', async ({ site, page }) => {
  site.write('report.html', PAGE);
  const review = await site.open('report.html');
  const box = review.card.getByRole('textbox');
  const arrow = review.card.getByRole('button', { name: 'Who sees it' });
  const menu = page.getByRole('menu').filter({ has: page.getByRole('menuitemradio') });
  const rows = menu.getByRole('menuitemradio');

  await review.frame.locator('#title').dblclick({ position: { x: 20, y: 15 } });
  await page.locator('.bubble').click();
  await box.fill('Name the service');
  await arrow.click();
  await expect(rows.locator('b')).toHaveText(['Comment', 'Ask agent', 'Ask agent privately']);
  await box.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(box).toHaveValue('Name the service');

  await arrow.focus();
  await page.keyboard.press('Enter');
  await expect(rows.first()).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(arrow).toBeFocused();
  await expect(menu).toHaveCount(0);
  await expect(box).toHaveValue('Name the service');

  await arrow.click();
  await rows.filter({ hasText: 'Everyone sees your question' }).click();
  const ask = review.card.getByRole('button', { name: 'Ask agent', exact: true });
  await expect(box).toHaveAttribute('placeholder', 'Ask the agent. Everyone sees it.');
  await expect(ask).toHaveClass(/red/);
  await ask.click();

  // Nobody listens yet, so the ask is kept for later and the page says so.
  await expect(page.getByText('It goes to the agent once one is listening')).toBeVisible();
  await expect(review.pin(1)).toHaveClass(/queued/);
  const thread = await review.thread('Name the service');
  expect(thread).toMatchObject({ status: 'sent', anchor: { quote: 'Latency' } });
  expect(thread.sentAt).toBeTruthy();
  const state = () =>
    review.frame.locator('body').evaluate(() => ({
      highlighted: CSS.highlights.get('fusen')?.size ?? 0,
      isSelected: !globalThis.getSelection().isCollapsed,
    }));
  await expect.poll(state).toEqual({ highlighted: 1, isSelected: false });
  await review.pin(1).click();
  await expect(review.card.locator('.label')).toHaveText('Waits for the agent');
  await expect(review.card.getByRole('button', { name: 'Delete message' })).toHaveCount(1);
});

test('opening a thread or a panel lets go of the text selected in the page', async ({ site, page }) => {
  site.write('report.html', PAGE);
  const review = await site.open('report.html');
  await review.leave('Since when?', { mode: 'Comment' });
  const bubble = page.locator('.bubble');
  const isSelected = () => review.frame.locator('body').evaluate(() => !globalThis.getSelection().isCollapsed);
  const list = page.getByRole('dialog', { name: 'Comments' });
  const select = async () => {
    await review.frame.locator('#title').dblclick({ position: { x: 20, y: 15 } });
    await expect(bubble).toBeVisible();
    expect(await isSelected()).toBe(true);
  };
  const expectLetGo = async () => {
    await expect(bubble).toHaveCount(0);
    await expect.poll(isSelected).toBe(false);
  };

  await select();
  await review.pin(1).click();
  await expect(review.card.locator('.tnum')).toHaveText('#1');
  await expectLetGo();

  // The other way round, the thread gives way to the selection.
  await select();
  await expect(review.card).toHaveCount(0);
  await page.getByRole('button', { name: /^Comments/ }).click();
  await expect(list).toBeVisible();
  await expectLetGo();
});

const STUCK = `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><title>Sticky</title>
<style>body{margin:0;font:16px/1.5 sans-serif} header,h2{position:sticky;margin:0;background:#eee}
header{top:0;height:60px} h2{top:60px} section p{height:500px;margin:0} #line{margin:20px} .tall{height:2000px}
#fix{position:fixed;left:200px;top:420px}</style>
<header id="banner">Banner</header>
<section><h2 id="head">Section heading</h2><p>Long section.</p></section>
<p id="line">A line like any other.</p><div class="tall"></div><button id="fix">Fixed button</button>`;

const SPOTS = ['#banner', '#head', '#fix', '#line'];

// How far pin `number` is from what it is pinned to.
async function offsetOf(review, number) {
  const pin = await review.pin(number).boundingBox();
  const target = await review.frame.locator(SPOTS[number - 1]).boundingBox();
  return [Math.round(pin.x - target.x), Math.round(pin.y - target.y)];
}

const scrollPageTo = (review, top) =>
  review.frame.locator('html').evaluate((_html, y) => globalThis.scrollTo(0, y), top);

test('pins on sticky and fixed parts stay on them while scrolling, after a reload and on a narrow screen', async ({
  site,
  page,
}) => {
  site.write('sticky.html', STUCK);
  const review = await site.open('sticky.html');
  for (const selector of SPOTS) {
    await review.post({ body: selector, anchor: { selector, x: 0.2, y: 0.5 } });
  }
  await expect(review.pins).toHaveCount(SPOTS.length);
  const measure = () => Array.fromAsync([1, 2, 3, 4], (number) => offsetOf(review, number));
  const atTop = await measure();
  // Each of these pins is as far from its target as in `places`, on screen or not.
  const stays = async (numbers, places) => {
    for (const number of numbers) {
      await expect.poll(() => offsetOf(review, number), `pin ${number}`).toEqual(places[number - 1]);
    }
  };
  const top = async (selector) => {
    const box = await review.frame.locator(selector).boundingBox();
    return box.y;
  };

  await scrollPageTo(review, 40);
  await stays([1, 2, 3, 4], atTop);
  // Far enough for the heading to leave with its section, and its pin with it.
  await scrollPageTo(review, 900);
  await expect.poll(() => top('#head')).toBeLessThan(0);
  await stays([1, 2, 3], atTop);
  await review.open();
  await scrollPageTo(review, 900);
  await stays([1, 2, 3], atTop);
  // Narrower, every target has another width, so the pins' places are measured afresh before scrolling again. Until the
  // heading's pin has moved across, and is as far down on it as before, the pins haven't caught up yet.
  await page.setViewportSize({ width: 390, height: 844 });
  await scrollPageTo(review, 0);
  const [, down] = atTop[1];
  await expect
    .poll(async () => {
      const [x, y] = await offsetOf(review, 2);
      return x < 100 && y === down;
    })
    .toBe(true);
  const narrow = await measure();
  await scrollPageTo(review, 200);
  await stays([1, 2, 3], narrow);
});

test('threads on one spot have their pins side by side, each opening its own', async ({ site }) => {
  site.write('report.html', PAGE);
  const review = await site.open('report.html');
  const spot = { selector: '#first', x: 0.1, y: 0.5 };
  for (const body of ['First here', 'Second here', 'Third here']) {
    await review.post({ body, anchor: spot });
  }
  await review.post({ body: 'Elsewhere', anchor: { selector: '#title', x: 0.1, y: 0.5 } });
  await expect(review.pins).toHaveCount(4);
  const places = () => Array.fromAsync([1, 2, 3, 4], (number) => review.pin(number).boundingBox());
  const eachOpensItsOwn = async () => {
    for (const [index, body] of ['First here', 'Second here', 'Third here'].entries()) {
      await review.showThread(index + 1);
      await expect(review.card.locator('.msg .body')).toHaveText([body]);
    }
  };

  const [first, second, third, other] = await places();
  expect([second.y, third.y]).toEqual([first.y, first.y]);
  expect(second.x).toBeGreaterThanOrEqual(first.x + first.width);
  expect(third.x).toBeGreaterThanOrEqual(second.x + second.width);
  expect(other.x).toBe(first.x);
  await eachOpensItsOwn();
  await review.open();
  await expect(review.pins).toHaveCount(4);
  await expect.poll(places).toEqual([first, second, third, other]);
  await eachOpensItsOwn();
});
