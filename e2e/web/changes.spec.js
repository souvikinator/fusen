import { markedTags } from '../lib/page-text.js';
import { expect, test } from '../lib/web-fixtures.js';

const reportWith = (version, end) => `<!doctype html><title>Latency RCA</title>
<style>body{font:16px/1.6 system-ui;margin:40px}.tall{height:1600px}</style>
<h1 id="title">Latency RCA ${version}</h1><p id="first">Latency went up.</p><p class="tall">Long section.</p><p>${end}</p>`;

test('an edit to the file reloads the page and shows what changed', async ({ site, page }) => {
  site.write('report.html', reportWith('v1', 'The end.'));
  const review = await site.open('report.html');
  await review.post({ body: 'Why?', anchor: { selector: '#first' } });
  await expect(review.pins).toHaveCount(1);

  site.write('report.html', reportWith('v2', 'The end. Fixed by rolling back.'));

  await expect(review.frame.locator('#title')).toHaveText('Latency RCA v2');
  const pill = page.locator('.pill .pill-main');
  await expect(pill).toContainText('2 changes');
  await pill.click();
  await expect(pill).toContainText('1 of 2');
  await pill.click();
  await expect(pill).toContainText('2 of 2');
  await expect.poll(review.scrolledTo, 'stepping through the changes scrolls to them').toBeGreaterThan(0);
  await expect(review.pins).toHaveCount(1);
  expect(await markedTags(review.frame), 'only what changed is marked').toBe('H1,P');
  await page.getByRole('button', { name: 'Hide the changes' }).click();
  await expect(page.locator('.pill')).toHaveCount(0);
});

const PARTS = `<!doctype html><title>Parts</title><link rel="stylesheet" href="style.css"><link rel="stylesheet" href="later.css">
<h1 id="title">Rollout</h1><p id="first">Latency went up.</p><iframe id="inner" src="inner.html"></iframe>`;

test('it reloads for the files it uses, one that was missing too, and for no other', async ({ site, page }) => {
  site.write('style.css', 'h1{color:rgb(200, 0, 0)}');
  site.write('inner.html', '<p>Frame version one</p>');
  site.write('report.html', PARTS);
  const review = await site.open('report.html');
  const heading = review.frame.locator('#title');
  const framed = review.frame.frameLocator('#inner').locator('p');
  await expect(heading).toHaveCSS('color', 'rgb(200, 0, 0)');
  await expect(framed).toHaveText('Frame version one');

  // Absence has nothing to wait for, so this gives fusen, which looks at the files four times a second, a while.
  const reload = page.waitForEvent('framenavigated', { timeout: 2000 });
  site.write('notes.log', 'something else happened');
  await expect(reload).rejects.toThrow('Timeout');

  site.write('style.css', 'h1{color:rgb(0, 128, 0)}');
  await expect(heading).toHaveCSS('color', 'rgb(0, 128, 0)');
  site.write('inner.html', '<p>Frame version two</p>');
  await expect(framed).toHaveText('Frame version two');
  site.write('later.css', '#first{font-weight:700}');
  await expect(review.frame.locator('#first')).toHaveCSS('font-weight', '700');
});
