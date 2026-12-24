// The landing page's demo is drawn by the overlay's own components, so a change to those can break it. This draws the
// last frame of each of its scenes, as `hugo` would serve the files.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { SCENES } from '../../site/static/demo/scenes.js';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const SITE = 'http://landing.test';
const SERVED = [
  ['/_fusen/overlay/', 'web/overlay'],
  ['/_fusen/vendor/', 'web/vendor'],
  ['/', 'site/static'],
];
const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html' };

const PAGE = `<!doctype html><title>Demo</title>
<link rel="stylesheet" href="/site.css"><link rel="stylesheet" href="/demo.css">
<script type="application/json" data-fusen-page="demo" data-fusen-api="/demo" data-fusen-role="owner"></script>
<div id="stage" style="position: relative; width: 760px; height: 640px"></div>
<script type="module">
  import { html, render } from '/_fusen/vendor/htm-preact.js';
  import { ReviewDemo } from '/demo/review.js';
  globalThis.draw = (layout, state) =>
    render(html\`<\${ReviewDemo} layout=\${layout} state=\${state} />\`, document.querySelector('#stage'));
</script>`;

function serve(route) {
  const { pathname } = new URL(route.request().url());
  if (pathname === '/') {
    return route.fulfill({ contentType: 'text/html', body: PAGE });
  }
  const [prefix, folder] = SERVED.find(([start]) => pathname.startsWith(start));
  const file = path.join(ROOT, folder, pathname.slice(prefix.length));
  return fs.existsSync(file)
    ? route.fulfill({ contentType: TYPES[path.extname(file)], body: fs.readFileSync(file) })
    : route.fulfill({ status: 404 });
}

for (const layout of ['desk', 'phone']) {
  test(`the demo on the landing page draws every scene, ${layout}`, async ({ page }) => {
    const errors = [];
    page.on('pageerror', (error) => {
      errors.push(error.message);
    });
    await page.route(`${SITE}/**`, serve);
    await page.goto(SITE);
    await page.waitForFunction(() => 'draw' in globalThis);

    for (const { key, frames } of SCENES) {
      const state = frames.at(-1).page;
      await page.evaluate(([on, shown]) => globalThis.draw(on, shown), [layout, state]);
      const threads = page.locator('.pop .msg, .sheet .msg');

      await expect(page.locator('.toolbar'), key).toHaveCount(1);
      await expect(threads, key).toHaveCount(messagesShown(state));
      await expect(page.locator('.note:empty'), `${key}: a warning without words`).toHaveCount(0);
    }
    expect(errors).toEqual([]);
  });
}

// The messages of the thread a scene has open.
function messagesShown({ threads, openId }) {
  const open = threads.find((thread) => thread.id === openId);
  return open ? 1 + open.replies.length : 0;
}
