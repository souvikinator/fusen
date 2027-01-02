import { PHONE } from '../lib/share-fixtures.js';
import { expect, test } from '../lib/web-fixtures.js';

test.use(PHONE);

const PAGE = `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><title>Latency RCA</title>
<style>body{font:16px/1.6 system-ui;margin:20px}.tall{height:900px}</style>
<h1 id="title">Latency RCA</h1><p id="first">Latency went up.</p><div class="tall"></div><p>The end.</p>`;

// A comment that is there already, made as on a phone: a tap on the corner of a part, and the sheet.
async function comment(review, body, on) {
  const sheet = review.page.locator('.sheet');
  await review.tool('Comment (C)').tap();
  await expect(review.frame.locator('html')).toHaveAttribute('data-fusen-mode', 'comment');
  await review.frame.locator(on).tap({ position: { x: 1, y: 1 } });
  await sheet.getByRole('textbox').fill(body);
  await sheet.getByRole('textbox').press('Enter');
  await expect(sheet).toHaveCount(0);
}

async function report(site) {
  site.write('report.html', PAGE);
  const review = await site.open('report.html');
  await comment(review, 'Why did it go up? '.repeat(8).trim(), '#title');
  await comment(review, 'Since when?', '#first');
  await review.open();
  await expect(review.pins).toHaveCount(2);
  return review;
}

test('the toolbar fits a phone, and the page has room under it', async ({ site, page }) => {
  const review = await report(site);
  const bar = await page.locator('.toolbar').boundingBox();
  expect(bar.x + bar.width).toBeLessThanOrEqual(page.viewportSize().width);
  await expect(review.status).toBeVisible();

  // Scrolled as far as it goes, the last line is above the toolbar and not under it.
  const lastLine = review.frame.getByText('The end.');
  const endOfPage = async () => {
    await review.frame.locator('html').evaluate((html) => html.scrollTo(0, html.scrollHeight));
    const { y, height } = await lastLine.boundingBox();
    return y + height;
  };
  await expect.poll(endOfPage).toBeLessThanOrEqual(bar.y);
});

test('read and answer a thread in the sheet', async ({ site, page }) => {
  const review = await report(site);
  const sheet = page.locator('.sheet');
  const box = sheet.getByRole('textbox');
  const messages = sheet.locator('.msg');
  const send = sheet.getByRole('button', { name: 'Reply', exact: true });

  await review.pin(1).tap();
  const at = await sheet.boundingBox();
  const bar = await page.locator('.toolbar').boundingBox();
  expect(at.y + at.height).toBeLessThanOrEqual(bar.y);
  await expect(sheet.locator('.corner')).toHaveCount(0);

  const fold = sheet.getByRole('button', { name: 'Fold the thread' });
  await expect(fold).toHaveAttribute('aria-expanded', 'true');
  await fold.tap();
  await expect(sheet.getByRole('button', { name: 'Show the thread' })).toHaveAttribute('aria-expanded', 'false');
  await expect(box).toHaveCount(0);
  await expect(sheet.locator('.folded-line')).toContainText('You Why did it go up?');
  await sheet.locator('.folded-line').tap();
  await expect(box).toBeVisible();

  await box.fill('Phone reply by Enter');
  await box.press('Enter');
  await expect(messages).toHaveCount(2);
  await box.fill('Phone reply by the button '.repeat(8));
  await send.tap();
  await expect(messages).toHaveCount(3);
  await expect(box).toHaveValue('');
  await expect(send).toBeDisabled();
  await box.press('Escape');
  await expect(sheet).toHaveCount(0);
});

test('leave a comment and resolve a thread on a phone', async ({ site, page }) => {
  const review = await report(site);
  const sheet = page.locator('.sheet');

  // Starting to comment puts the Comments list away.
  const list = page.getByRole('dialog', { name: 'Comments' });
  await page.getByRole('button', { name: /^Comments/ }).tap();
  await expect(list).toBeVisible();
  await review.tool('Comment (C)').tap();
  await expect(list).toHaveCount(0);
  await expect(page.getByText('Tap the page to comment')).toBeVisible();
  await expect(review.frame.locator('html')).toHaveAttribute('data-fusen-mode', 'comment');
  await review.frame.locator('#title').tap({ position: { x: 30, y: 8 } });
  await expect(sheet.locator('.thead b')).toHaveText('New comment');
  await sheet.getByRole('textbox').fill('Posted from the sheet');
  await sheet.getByRole('textbox').press('Enter');
  await expect(sheet).toHaveCount(0);
  await expect(review.pins).toHaveCount(3);

  await review.pin(3).tap();
  await expect(sheet.locator('.tnum')).toHaveText('#3');
  // Nothing to delete with until a message is tapped.
  await expect(sheet.getByRole('button', { name: /^Delete/ })).toHaveCount(0);
  await sheet.getByRole('button', { name: 'Resolve' }).tap();
  await expect(sheet).toHaveCount(0);
  await expect(review.pins).toHaveCount(2);
});

test('tapping another spot moves a comment that is not posted yet, and keeps what was written', async ({
  site,
  page,
}) => {
  const review = await report(site);
  const box = page.locator('.sheet').getByRole('textbox', { name: 'Comment' });
  const draft = page.locator('.pin.draft');
  await review.tool('Comment (C)').tap();
  await expect(review.frame.locator('html')).toHaveAttribute('data-fusen-mode', 'comment');
  await review.frame.locator('#first').tap();
  await box.fill('Mine');
  const before = await draft.boundingBox();

  await review.frame.locator('#title').tap({ position: { x: 200, y: 8 } });
  const heightOfPin = async () => {
    const { y } = await draft.boundingBox();
    return y;
  };
  await expect.poll(heightOfPin).toBeLessThan(before.y - 40);
  await expect(box).toHaveValue('Mine');
  await box.press('Enter');
  await expect(review.pins).toHaveCount(3);
  const stored = await review.thread('Mine');
  expect(stored.anchor.selector).toContain('title');
});

test('the menu of who sees it can be used in full, though it is taller than the sheet', async ({ site, page }) => {
  const review = await report(site);
  const arrow = page.getByRole('button', { name: 'Who sees it' });
  const rows = page.getByRole('menuitemradio');
  const send = (name) => page.locator('.sheet').getByRole('button', { name, exact: true });
  await review.tool('Comment (C)').tap();
  await expect(review.frame.locator('html')).toHaveAttribute('data-fusen-mode', 'comment');
  await review.frame.locator('#first').tap();

  await arrow.tap();
  await rows.filter({ hasText: 'Ask agent privately' }).tap();
  await expect(send('Ask privately')).toBeVisible();
  await arrow.tap();
  await rows.first().tap();

  await expect(rows).toHaveCount(0);
  await expect(send('Comment')).toBeVisible();
});

test('with fusen stopped, a narrow bar shows the red ring alone, inside it', async ({ site, sandbox, page }) => {
  const review = await report(site);

  await sandbox.fusen(['stop']);

  await expect(review.status).toHaveAccessibleName('fusen isn’t running');
  await expect(review.status.getByText('fusen isn’t running')).toBeHidden();
  const ring = await review.status.locator('.dot.stopped').boundingBox();
  const bar = await page.locator('.toolbar').boundingBox();
  expect(ring.x).toBeGreaterThanOrEqual(bar.x);
  expect(ring.x + ring.width).toBeLessThanOrEqual(bar.x + bar.width);
});

test.describe('on a 360 pixel phone', () => {
  test.use({ viewport: { width: 360, height: 740 } });

  test('a long latest message is cut short in the folded sheet', async ({ site, page }) => {
    const review = await report(site);
    const sheet = page.locator('.sheet');

    await review.pin(1).tap();
    await sheet.getByRole('button', { name: 'Fold the thread' }).tap();

    const line = sheet.locator('.folded-line');
    await expect(line).toHaveCSS('text-overflow', 'ellipsis');
    expect(await line.evaluate((text) => text.scrollWidth > text.clientWidth)).toBe(true);
    const at = await sheet.boundingBox();
    expect(at.x + at.width).toBeLessThanOrEqual(360);
  });
});

test('the last line of a page scrolls clear of the sheet of its open comment', async ({ site, page }) => {
  site.write(
    'notes.html',
    `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><title>Notes</title>
<style>body{font:16px/1.6 system-ui;margin:20px}.tall{height:1200px}</style>
<p>Notes of the week.</p><div class="tall"></div><p id="last">Ship it on Friday.</p>`,
  );
  const review = await site.open('notes.html');
  await comment(review, 'Which Friday?', '#last');
  await review.open();
  await expect(review.pins).toHaveCount(1);
  const line = review.frame.getByText('Ship it on Friday.');
  await line.scrollIntoViewIfNeeded();

  await review.pin(1).tap();
  const sheet = page.locator('.sheet');
  await expect(sheet).toBeVisible();
  const underSheet = async () => {
    const { y, height } = await line.boundingBox();
    const { y: top } = await sheet.boundingBox();
    return y + height - top;
  };
  await expect.poll(underSheet, 'the commented line is seen above the sheet').toBeLessThanOrEqual(0);
});
