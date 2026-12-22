import { expect, test } from '../lib/web-fixtures.js';

const ANSWER = `### Where the time goes

About **38%** of requests take the slow path in \`checkout-api\`.

| Stage | p99 |
|:---|---:|
| Before | 0.4s |
| After | 2.4s |

1. Roll back the pool size.
2. Add a p95 line.

\`\`\`sh
kubectl rollout undo deploy/checkout
\`\`\`

Details: https://example.com/rca. [Bad](javascript:alert(1)) and <img src=x onerror=alert(1)> stay text.`;

const PAGE = `<!doctype html><title>Card sizes</title>
<style>body{margin:0;font:16px/1.5 sans-serif} p{margin:0;padding:24px 40px} #right{text-align:right} .tall{height:1500px}</style>
<p id="left">Left words at the start of the page.</p>
<p id="right">Right words at the end.</p>
<table id="costs"><tr><td>Request from the app</td><td>4,594</td><td>$248</td></tr></table>
<p class="tall">A long section.</p>
<p id="bottom">Bottom words, low on the page.</p>`;

async function cardPage(site, agent) {
  site.write('card.html', PAGE);
  const review = await site.open('card.html', { title: 'Card sizes' });
  const left = await review.post({ body: 'Why is it slow?', anchor: { quote: 'Left words', selector: '#left' } });
  await agent.reply(left.id, ANSWER);
  await review.post({ body: 'And this one?', anchor: { quote: 'Right words at the end', selector: '#right' } });
  await review.post({ body: 'Down here', anchor: { quote: 'Bottom words', selector: '#bottom' } });
  // Opened again with its comments there: a page with none shows a hint for a while, over where the card's corner goes.
  await review.open();
  await expect(review.pins).toHaveCount(3);
  return review;
}

const isNear = (a, b) => Math.abs(a - b) < 1.5;

async function boxOf(review) {
  const box = await review.card.boundingBox();
  return { ...box, right: box.x + box.width, bottom: box.y + box.height };
}

async function sizeOf(review) {
  const { width, height } = await boxOf(review);
  return [width, height];
}

// Drags the card's corner by this much with the mouse, and says where the card then is.
async function dragCorner(page, review, x, y) {
  const corner = await review.card.getByRole('button', { name: /^Resize the thread/ }).boundingBox();
  const from = { x: corner.x + corner.width / 2, y: corner.y + corner.height / 2 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + x, from.y + y, { steps: 3 });
  await page.mouse.up();
  await expect(review.card).not.toHaveClass(/resizing/);
  return boxOf(review);
}

test('read an answer in markdown and copy its code', async ({ site, agent, page, context }) => {
  const review = await cardPage(site, agent);
  await review.pin(1).click();
  const answer = review.card.locator('.body.md').nth(1);

  await expect(answer.locator('.h')).toHaveText('Where the time goes');
  await expect(answer.locator('strong')).toHaveText('38%');
  await expect(answer.locator('p code')).toHaveText('checkout-api');
  await expect(answer.getByRole('cell')).toHaveText(['Before', '0.4s', 'After', '2.4s']);
  await expect(answer.getByRole('cell').last()).toHaveCSS('text-align', 'right');
  await expect(answer.locator('ol > li')).toHaveCount(2);
  await expect(answer.locator('pre')).toHaveText('kubectl rollout undo deploy/checkout');
  // Only a web address becomes a link; other markup stays text.
  const link = answer.getByRole('link');
  await expect(link).toHaveCount(1);
  await expect(link).toHaveAttribute('href', 'https://example.com/rca');
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(answer.locator('img')).toHaveCount(0);
  await expect(answer).toContainText('<img src=x onerror=alert(1)>');
  await expect(answer).toContainText('[Bad](javascript:');

  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await answer.getByRole('button', { name: 'Copy code' }).click();
  await expect(answer.getByRole('button', { name: 'Copied' })).toBeVisible();
  const box = review.card.getByRole('textbox');
  await box.press('ControlOrMeta+v');
  await expect(box, 'what was copied').toHaveValue('kubectl rollout undo deploy/checkout');

  await review.card.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: /^Comments/ }).click();
  await expect(page.getByRole('dialog', { name: 'Comments' }).locator('p', { hasText: 'time goes' })).toHaveText(
    'Where the time goes',
  );
});

test('resize a thread by its corner, and keep that size', async ({ site, agent, page }) => {
  const review = await cardPage(site, agent);
  const corner = review.card.locator('.corner');
  const view = page.viewportSize();

  await review.pin(1).click();
  await expect(corner).toHaveClass(/right bottom/);
  const start = await boxOf(review);
  const grown = await dragCorner(page, review, 200, 120);
  expect(isNear(grown.x, start.x) && isNear(grown.y, start.y), 'the side by the pin stays').toBe(true);
  expect(isNear(grown.width, start.width + 200) && isNear(grown.height, start.height + 120)).toBe(true);
  const huge = await dragCorner(page, review, 4000, 4000);
  const bar = await page.locator('.toolbar').boundingBox();
  expect(isNear(huge.right, view.width - 12), 'it stops at the edge of the window').toBe(true);
  expect(huge.bottom).toBeLessThanOrEqual(bar.y + 0.5);
  const tiny = await dragCorner(page, review, -4000, -4000);
  expect([tiny.width, tiny.height, tiny.x, tiny.y]).toEqual([280, 220, start.x, start.y]);
  const chosen = await dragCorner(page, review, 160, 140);

  // Another thread opens at that size. One left of its pin grows to the left.
  await review.showThread(2);
  await expect(corner).toHaveClass(/left/);
  const other = await boxOf(review);
  const pin = await review.pin(2).boundingBox();
  expect(isNear(other.width, chosen.width) && isNear(other.height, chosen.height)).toBe(true);
  expect(other.right).toBeLessThan(pin.x);
  const wider = await dragCorner(page, review, -120, 0);
  expect(isNear(wider.right, other.right) && isNear(wider.width, other.width + 120)).toBe(true);
  const atEdge = await dragCorner(page, review, -4000, 0);
  expect(isNear(atEdge.x, 8) && isNear(atEdge.right, other.right)).toBe(true);
  const heights = () =>
    review.card
      .locator('.msg')
      .evaluateAll((rows) => rows.map((row) => Math.round(row.getBoundingClientRect().height)));
  const packed = await heights();
  const taller = await dragCorner(page, review, 0, 200);
  expect(taller.height).toBeGreaterThan(atEdge.height + 150);
  expect(await heights(), 'messages keep their own height').toEqual(packed);

  // The size is kept over a reload.
  await review.showThread(1);
  const narrower = await dragCorner(page, review, -300, 0);
  await review.open();
  await review.pin(1).click();
  const kept = await boxOf(review);
  expect([kept.width, kept.height]).toEqual([narrower.width, narrower.height]);
  const handle = review.card.getByRole('button', { name: /^Resize the thread/ });
  await handle.press('ArrowRight');
  await expect.poll(() => sizeOf(review)).toEqual([kept.width + 24, kept.height]);
  await handle.press('ArrowDown');
  await expect.poll(() => sizeOf(review)).toEqual([kept.width + 24, kept.height + 24]);
  await handle.press('Home');
  await expect(review.card).toHaveCSS('width', '320px');
  await dragCorner(page, review, 100, 100);
  await handle.dblclick();
  await expect(review.card).toHaveCSS('width', '320px');
  await review.open();
  await review.pin(1).click();
  await expect(review.card, 'the size is forgotten').toHaveCSS('width', '320px');
});

test('a thread pushed up by the window bottom grows upward', async ({ site, agent, page }) => {
  const review = await cardPage(site, agent);
  await review.frame.locator('#bottom').scrollIntoViewIfNeeded();
  await expect.poll(review.scrolledTo).toBeGreaterThan(500);
  await review.pin(3).click();
  await expect(review.card.locator('.corner')).toHaveClass(/top/);
  const low = await boxOf(review);

  const taller = await dragCorner(page, review, 0, -150);
  expect(isNear(taller.bottom, low.bottom) && isNear(taller.height, low.height + 150)).toBe(true);
  const shorter = await dragCorner(page, review, 0, 4000);
  expect(isNear(shorter.bottom, low.bottom), 'it stays on the bottom').toBe(true);
  expect(shorter.height).toBeLessThanOrEqual(taller.height);
});

test('quote text across table cells, and find a quote saved the old way', async ({ site, agent, page }) => {
  const review = await cardPage(site, agent);
  const cells = review.frame.locator('#costs td');
  const first = await cells.first().boundingBox();
  const last = await cells.last().boundingBox();

  await page.mouse.move(first.x + 2, first.y + first.height / 2);
  await page.mouse.down();
  await page.mouse.move(last.x + last.width - 1, last.y + last.height / 2, { steps: 5 });
  await page.mouse.up();
  await page.locator('.bubble').click();
  await expect(review.card.locator('.quote')).toHaveText('“Request from the app 4,594 $248”');
  await review.card.getByRole('textbox').fill('Across the cells');
  await review.card.getByRole('textbox').press('Enter');
  await expect(review.pins).toHaveCount(4);
  // Cells run together, as fusen saved quotes before it put a space between them.
  await review.post({ body: 'Quoted the old way', anchor: { quote: 'the app4,594', selector: '#costs' } });
  await expect(review.pins).toHaveCount(5);
});
