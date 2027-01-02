// The demo's guide, followed step by step on the files `make demo-build` made. The comment layer in it is the real one,
// and only its server is swapped, so a change to what the two say to each other can break it.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

const BUILT = fileURLToPath(new URL('../../demo/public', import.meta.url));
const DEMO = 'http://demo.test';
const TYPES = {
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.html': 'text/html',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.mp4': 'video/mp4',
};

// What the page tells visits.js, which is only in a build that counts visits.
const KEEP_WHAT_IS_SAID = `globalThis.said = [];
  document.addEventListener('visitor-did', ({ detail }) => said.push(detail));`;

function serve(route) {
  const { pathname } = new URL(route.request().url());
  const file = path.join(BUILT, pathname.endsWith('/') ? `${pathname}index.html` : pathname);
  return fs.existsSync(file)
    ? route.fulfill({ contentType: TYPES[path.extname(file)], body: fs.readFileSync(file) })
    : route.fulfill({ status: 404, contentType: TYPES['.html'], body: fs.readFileSync(path.join(BUILT, '404.html')) });
}

async function open(page) {
  const problems = [];
  page.on('pageerror', (error) => {
    problems.push(error.message);
  });
  page.on('response', (response) => {
    if (response.status() === 404) {
      problems.push(`${response.url()} is missing`);
    }
  });
  await page.route(`${DEMO}/**`, serve);
  await page.addInitScript({ content: KEEP_WHAT_IS_SAID });
  await page.goto(DEMO);
  return { problems, report: page.frameLocator('#fusen-page') };
}

test('a visitor drops a pin, asks, sees the edit and meets a teammate', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { problems, report } = await open(page);
  const count = page.locator('.guide .count');
  await expect(count).toHaveText('0 of 4');
  const pins = page.getByRole('button', { name: /^Comment \d+$/ });
  await expect(pins).toHaveCount(2);
  const marked = page.locator('.pin:is(.changed, .removed, .unsure)');
  await expect(marked, 'nothing has changed yet').toHaveCount(0);

  await page.getByRole('button', { name: 'Comment (C)' }).click();
  await report.locator('#p99 .big').click();
  await expect(count).toHaveText('1 of 4');

  await page.getByRole('textbox', { name: 'Comment' }).fill('What is normal?');
  await page.getByRole('button', { name: 'Who sees it' }).click();
  await page.getByRole('menuitemradio', { name: /^Ask agent Everyone/ }).click();
  await page.getByRole('button', { name: 'Ask agent', exact: true }).click();
  await expect(count).toHaveText('2 of 4');
  await expect(report.locator('#p99')).toContainText('Normal is 180 ms');

  await page.getByRole('button', { name: /^Comment 3/ }).click();
  await expect(page.locator('.pop')).toContainText('I added that under the figure.');
  await expect(count).toHaveText('3 of 4');

  await page.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'Share' }).click();
  await expect(count).toHaveText('4 of 4');
  await expect(page.getByRole('button', { name: /^Comment 4/ })).toBeVisible();

  await expect(page.locator('.guide').getByRole('button', { name: 'Copy prompt for your agent' })).toBeVisible();
  await expect(page.locator('.guide').getByRole('link', { name: 'Star on GitHub' })).toBeVisible();
  const said = await page.evaluate(() => globalThis.said);
  expect(said).toEqual(['demo_pin', 'demo_ask', 'demo_read_answer', 'demo_share']);
  expect(problems).toEqual([]);
});

test('every part of the report has one edit ready, and the comments on it find their place', async ({ page }) => {
  const { report } = await open(page);
  const parts = report.locator('[data-part]');
  await expect(page.getByRole('button', { name: /^Comment 2/ })).toBeAttached();
  const ready = await parts.evaluateAll((all) => all.map((part) => part.querySelectorAll('template[data-say]').length));
  expect(ready.length).toBeGreaterThan(0);
  expect(new Set(ready)).toEqual(new Set([1]));
});

test('on a phone the guide starts folded and makes way for the toolbar', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  const guide = page.locator('.guide');
  await expect(guide).toBeHidden();
  await page.getByRole('button', { name: /^Drop a pin/ }).click();
  await expect(guide).toBeVisible();
  await page.getByRole('button', { name: 'Comment (C)' }).click();
  await expect(guide).toBeHidden();
});

test('a wrong address says so and leads back to the demo', async ({ page }) => {
  await page.route(`${DEMO}/**`, serve);
  await page.goto(`${DEMO}/old/link/`);
  await expect(page.getByRole('heading', { name: "This page isn't here." })).toBeVisible();
  await page.getByRole('link', { name: 'Open the demo' }).click();
  await expect(page.locator('.guide .count')).toHaveText('0 of 4');
});
