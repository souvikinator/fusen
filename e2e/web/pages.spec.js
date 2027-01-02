import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '../lib/web-fixtures.js';

// The page takes C for itself, as a page with keys of its own does.
const PAGE = `<!doctype html><title>Latency RCA</title><p id="first">Latency went up.</p><a href="other.html">another page</a>
<script>document.addEventListener('keydown', (e) => { if (e.key === 'c') e.preventDefault(); });</script>`;

async function twoPages(site) {
  site.write('old.html', '<p>old</p>');
  const old = await site.open('old.html', { title: 'Old notes' });
  site.write('report.html', PAGE);
  const review = await site.open('report.html', { title: 'Latency RCA' });
  return { old, review };
}

test('follow a link away from the page under review, and come back', async ({ site, page }) => {
  site.write('other.html', '<p id="other">Another page, next to the report.</p>');
  site.write('report.html', PAGE);
  const review = await site.open('report.html');
  await review.post({ body: 'Why?', anchor: { selector: '#first' } });
  await expect(review.pins).toHaveCount(1);
  const back = page.getByRole('button', { name: /Back to it/ });

  await review.frame.getByRole('link', { name: 'another page' }).click();
  await expect(back).toBeVisible();
  await expect(review.pins).toHaveCount(0);
  await back.click();
  await expect(review.pins).toHaveCount(1);
  await expect(back).toHaveCount(0);

  // A key the page handles itself is not a fusen shortcut; one it leaves alone is.
  await review.frame.locator('#first').click();
  await page.keyboard.press('c');
  await page.keyboard.press('p');
  await expect(page.getByRole('dialog', { name: 'Pages' })).toBeVisible();
  await expect(review.tool('Comment (C)')).toHaveAttribute('aria-pressed', 'false');
});

test('search Pages and remove a page from fusen', async ({ site, sandbox, page }) => {
  const { old, review } = await twoPages(site);
  const pages = page.getByRole('dialog', { name: 'Pages' });
  const search = pages.getByRole('combobox', { name: 'Search pages' });
  const rows = pages.getByRole('option');

  await page.keyboard.press('p');
  await expect(search).toBeFocused();
  await expect(rows).toHaveCount(2);
  await expect(rows.filter({ hasText: 'You’re here' }), 'the list starts on this page').toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(pages.locator('.foot > :last-child')).toHaveClass('brand');
  await expect(pages.locator('.foot .brand .v')).not.toBeEmpty();
  // A long version is cut short, and the key hints beside it stay on one line.
  const layout = await pages.locator('.foot').evaluate((foot) => {
    const version = foot.querySelector(':scope .brand .v');
    version.textContent = 'dev-f42cbd1-dirty-20261214061809-with-a-long-tail-for-good-measure';
    const hints = [...foot.querySelectorAll(':scope .act')];
    return {
      hints: hints.length,
      tallest: Math.max(...hints.map((hint) => hint.offsetHeight)),
      isCut: version.scrollWidth > version.clientWidth,
      fits: foot.scrollWidth <= foot.clientWidth,
    };
  });
  expect(layout).toMatchObject({ isCut: true, fits: true });
  expect(layout.hints).toBeGreaterThanOrEqual(2);
  expect(layout.tallest).toBeLessThan(30);

  await search.fill('old.html');
  await expect(rows).toHaveCount(1);
  await expect(rows).toHaveAttribute('aria-selected', 'true');
  await expect(rows).toContainText('old.html');
  await rows.getByRole('button', { name: 'Remove from fusen' }).click();
  await expect(rows).toContainText('Remove “Old notes”?');
  await page.keyboard.press('Enter');
  await expect(rows).toHaveCount(0);
  const overview = await sandbox.api('/api/overview');
  expect(overview.pages.map((listed) => listed.id)).toEqual([review.pageId]);
  expect(overview.pages.map((listed) => listed.id)).not.toContain(old.pageId);
  expect(fs.existsSync(path.join(sandbox.project, 'old.html')), 'the file stays').toBe(true);

  await page.keyboard.press('Escape');
  await expect(search).toHaveValue('');
  await expect(rows).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(pages).toHaveCount(0);
});

test('open a page from the home page', async ({ site, sandbox, page }) => {
  const { review } = await twoPages(site);
  const pages = page.getByRole('region', { name: 'Pages' });
  const search = pages.getByRole('combobox', { name: 'Search pages' });

  await page.goto(`http://fusen.localhost:${sandbox.env.FUSEN_PORT}/`);
  await expect(pages.getByRole('option')).toHaveCount(2);
  await expect(page.locator('.toolbar, .scrim')).toHaveCount(0);
  await expect(pages.getByRole('button', { name: /Close/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(pages).toBeVisible();
  await search.fill('Latency');
  await expect(pages.getByRole('option')).toHaveCount(1);
  await search.press('Enter');
  await expect(page).toHaveURL(review.link);
  await expect(review.tool('Comment (C)')).toBeVisible();
});

test('the home page says when fusen stops, keeps its list, and clears up when fusen is back', async ({
  site,
  sandbox,
  page,
}) => {
  // The home page asks for its list again every ten seconds.
  test.slow();
  await twoPages(site);
  const pages = page.getByRole('region', { name: 'Pages' });
  const search = pages.getByRole('combobox', { name: 'Search pages' });
  const lost = page.getByRole('alert');
  await page.goto(`http://fusen.localhost:${sandbox.env.FUSEN_PORT}/`);
  await expect(pages.getByRole('option')).toHaveCount(2);
  await search.fill('Latency');
  await expect(pages.getByRole('option')).toHaveCount(1);
  await expect(lost).toHaveCount(0);

  await sandbox.fusen(['stop']);

  await expect(lost).toHaveText('fusen isn’t running. Run fusen open to start it again.', { timeout: 20_000 });
  await expect(lost.locator('code')).toHaveText('fusen open');
  await expect(search).toHaveValue('Latency');
  await expect(pages.getByRole('option')).toHaveCount(1);

  await sandbox.serve();

  await expect(lost).toHaveCount(0, { timeout: 20_000 });
  await expect(pages.getByRole('option')).toHaveCount(1);
});

test('the website is linked from the ⋯ menu, Pages and the home page', async ({ site, sandbox, page }) => {
  site.write('report.html', PAGE);
  const review = await site.open('report.html');
  const shell = page.locator('script[data-fusen-page]');
  const address = await shell.getAttribute('data-fusen-site');
  test.skip(!address, 'this build of fusen has no website address (build it with FUSEN_SITE_URL)');

  await review.tool('More').click();
  const menu = page.getByRole('menu', { name: 'More' });
  await expect(menu.getByRole('menuitem')).toHaveText(['Dark page', 'Hide toolbar', 'fusen']);
  const website = menu.getByRole('menuitem').last();
  await expect(website).toHaveAccessibleName('fusen website (opens in a new tab)');
  await expect(menu.locator('hr + [role=menuitem]')).toHaveText('fusen');
  await page.keyboard.press('Escape');

  await page.keyboard.press('p');
  const brand = page.getByRole('link', { name: /website \(opens in a new tab\)$/ });
  await expect(brand).toHaveAttribute('href', address);
  await expect(brand).toHaveAttribute('target', '_blank');
  await expect(brand).toHaveAttribute('rel', 'noopener');

  await page.goto(`http://fusen.localhost:${sandbox.env.FUSEN_PORT}/`);
  const docs = page.getByRole('link', { name: 'Docs' });
  await expect(docs).toHaveAttribute('href', new URL('introduction/', address).href);
  await expect(docs).toHaveAttribute('target', '_blank');
});
