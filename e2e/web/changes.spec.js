import { expectMarked } from '../lib/page-text.js';
import { sharePanel } from '../lib/sharing.js';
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
  await expectMarked(review.frame, 'H1', 'P');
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

// A page that changes by itself: it fades in, a script counts, and a click shows another tab.
const LIVELY = `<style>@keyframes appear{from{opacity:0}to{opacity:1}} p{animation:appear 1s}</style>
<p id="count">Counting</p><button id="next">Costs</button><p id="plan">The plan.</p>
<p id="costs" style="display:none">The costs.</p>
<script>
  let count = 0;
  setInterval(() => { document.querySelector('#count').textContent = 'Counted to ' + (count += 1); }, 300);
  document.querySelector('#next').addEventListener('click', () => {
    document.querySelector('#plan').style.display = 'none';
    document.querySelector('#costs').style.display = 'block';
  });
</script>`;

test('what a page changes by itself never counts as a change, only the edit does', async ({ site, sandbox, page }) => {
  site.write('report.html', reportWith('v1', 'The end.') + LIVELY);
  const review = await site.open('report.html');
  const share = sharePanel(page);
  await share.open();
  await share.turnOn('Same wifi');
  await share.close();
  const count = review.frame.locator('#count');
  const useThePage = async () => {
    await review.frame.locator('#next').click();
    await expect(review.frame.locator('#costs')).toBeVisible();
    await expect(count).toHaveText(/^Counted to/);
  };
  await useThePage();

  // fusen loads the page again when it is back, in case the file was edited meanwhile.
  await sandbox.fusen(['stop', '--updating']);
  await expect(page.locator('.toast').filter({ hasText: 'fusen is updating' })).toBeVisible();
  await sandbox.serve();
  await expect(review.frame.locator('#plan')).toBeVisible();
  await expect(count).toHaveText(/^Counted to/);
  await expectMarked(review.frame);
  await expect(page.locator('.pill')).toHaveCount(0);

  await useThePage();
  site.write('report.html', reportWith('v2', 'The end.') + LIVELY);
  await expect(review.frame.locator('#title')).toHaveText('Latency RCA v2');
  await expect(share.pill).toContainText('1 change');
  await expectMarked(review.frame, 'H1');
});

const drawnOnLoad = (title) => `<!doctype html><title>Costs</title><h1>Costs</h1><div id="chart"></div>
<script>addEventListener('load', () => { document.querySelector('#chart').innerHTML = '<h2>${title}</h2>'; });</script>`;

test('an edit to what a page draws once it has loaded is marked too', async ({ site }) => {
  site.write('costs.html', drawnOnLoad('Costs in May'));
  const review = await site.open('costs.html');
  await expect(review.frame.locator('h2')).toHaveText('Costs in May');

  site.write('costs.html', drawnOnLoad('Costs in June'));

  await expect(review.frame.locator('h2')).toHaveText('Costs in June');
  await expectMarked(review.frame, 'H2');
});
