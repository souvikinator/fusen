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
