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
