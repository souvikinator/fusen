// The website counts a visit only when it may: site/static/visits.js on a page with the parts Hugo gives it
// (site/layouts/partials/visits.html). Cloudflare's and Google's answers come from here, so nothing goes out.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

const SCRIPT = fs.readFileSync(fileURLToPath(new URL('../../site/static/visits.js', import.meta.url)), 'utf8');
const SITE = 'https://website.test';
const GOOGLE = 'https://google.test/tag.js';

const PAGE = `<!doctype html><title>Website</title>
<template id="google-tag" data-id="G-TEST"><script src="${GOOGLE}"></script></template>
<template id="visit-notice">
  <section aria-label="Visit counts"><button value="yes">Yes</button><button value="no">No</button></section>
</template>
<label hidden><input type="checkbox" id="count-visits"> Count my visits</label>
<script type="module" src="/visits.js"></script>`;

const DO_NOT_TRACK = `<script>Object.defineProperty(navigator, 'doNotTrack', { value: '1' })</script>`;

// Opens the website as a visitor whose country Cloudflare gives as `country`, or can't give at all. Google's script sets
// the cookies the real one does, on the site's whole domain.
async function visit(page, country, html = PAGE) {
  const tag = { runs: 0 };
  await page.route(`${SITE}/**`, (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/visits.js') {
      return route.fulfill({ contentType: 'text/javascript', body: SCRIPT });
    }
    if (pathname === '/cdn-cgi/trace') {
      return country
        ? route.fulfill({ body: `h=website.test\nuag=a loc=IN\nloc=${country}\ntls=TLSv1.3\n` })
        : route.fulfill({ status: 404 });
    }
    return route.fulfill({ contentType: 'text/html', body: html });
  });
  await page.route(GOOGLE, (route) => {
    tag.runs += 1;
    const body = `for (const name of ['_ga', '_ga_TEST']) document.cookie = name + '=1; path=/; domain=website.test'`;
    return route.fulfill({ contentType: 'text/javascript', body });
  });
  await page.goto(SITE);
  return tag;
}

const box = (page) => page.getByLabel('Count my visits');
const notice = (page) => page.getByRole('region', { name: 'Visit counts' });

async function expectCookies(page, names) {
  await expect
    .poll(async () => {
      const cookies = await page.context().cookies();
      return new Set(cookies.map(({ name }) => name));
    })
    .toEqual(new Set(names));
}

for (const [who, country] of [
  ['from Germany', 'DE'],
  ['from the UK', 'GB'],
  ['from Tor', 'T1'],
  ['from an unknown country', null],
]) {
  test(`a visitor ${who} is asked, and Google hears nothing before a yes`, async ({ page }) => {
    const tag = await visit(page, country);
    await expect(notice(page)).toBeVisible();
    await expect(box(page)).not.toBeChecked();
    expect(tag.runs).toBe(0);
    await expectCookies(page, []);

    await page.getByRole('button', { name: 'Yes' }).click();
    await expect(notice(page)).toHaveCount(0);
    await expectCookies(page, ['_ga', '_ga_TEST']);
    await page.reload();
    await expect(box(page)).toBeChecked();
    await expect(notice(page)).toHaveCount(0);
    expect(tag.runs).toBe(2);
  });
}

test('a no is kept, and nothing is loaded from Google', async ({ page }) => {
  const tag = await visit(page, 'DE');
  await page.getByRole('button', { name: 'No' }).click();
  await expect(notice(page)).toHaveCount(0);
  await page.reload();
  await expect(box(page)).toBeVisible();
  await expect(box(page)).not.toBeChecked();
  await expect(notice(page)).toHaveCount(0);
  expect(tag.runs).toBe(0);
});

test('a visitor from elsewhere is counted without being asked, and can turn it off and on', async ({ page }) => {
  const tag = await visit(page, 'IN');
  await expect(box(page)).toBeChecked();
  await expect(notice(page)).toHaveCount(0);
  await expectCookies(page, ['_ga', '_ga_TEST']);

  await box(page).uncheck();
  await expectCookies(page, []);
  expect(await page.evaluate(() => globalThis['ga-disable-G-TEST'])).toBe(true);
  await page.reload();
  await expect(box(page)).toBeVisible();
  await expect(box(page)).not.toBeChecked();
  expect(tag.runs).toBe(1);

  await box(page).check();
  await expectCookies(page, ['_ga', '_ga_TEST']);
  expect(tag.runs).toBe(2);
});

test('a browser that asks not to be tracked is neither counted nor asked', async ({ page }) => {
  const tag = await visit(page, 'IN', DO_NOT_TRACK + PAGE);
  await expect(box(page)).toBeDisabled();
  await expect(box(page)).not.toBeChecked();
  await expect(notice(page)).toHaveCount(0);
  expect(tag.runs).toBe(0);
});
