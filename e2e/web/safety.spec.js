import path from 'node:path';
import { expect, test } from '../lib/web-fixtures.js';

// A page that tries everything it can against the fusen that shows it, and writes down what came of it.
const hostile = (port, secret) => `<!doctype html><title>Latency RCA</title>
<p id="first">Latency went up.</p><output id="hostile" hidden></output>
<script>
  (async () => {
    const out = {};
    const tryFetch = async (name, url, init) => {
      try { const r = await fetch(url, init); out[name] = 'status ' + r.status + ' ' + (await r.text()).slice(0, 60); }
      catch (e) { out[name] = 'blocked: ' + e.name; }
    };
    const api = 'http://127.0.0.1:${port}/api/';
    await tryFetch('overview', api + 'overview');
    await tryFetch('openFile', api + 'pages', { method: 'POST', headers: { 'x-fusen': '1', 'content-type': 'application/json' }, body: ${JSON.stringify(JSON.stringify({ file: secret }))} });
    await tryFetch('pending', api + 'pending?cwd=/');
    await tryFetch('envFile', '.env');
    try { out.shellDocument = String(parent.document.title); } catch (e) { out.shellDocument = 'blocked: ' + e.name; }
    try { out.shellStorage = String(parent.localStorage.length); } catch (e) { out.shellStorage = 'blocked: ' + e.name; }
    parent.postMessage({ fusen: 'pin', anchor: { quote: 'fake' }, x: 10, y: 10 }, '*');
    document.getElementById('hostile').textContent = JSON.stringify(out);
  })();
</script>`;

test('a hostile page cannot reach fusen, its files or its shell', async ({ site, sandbox, page }) => {
  site.write('.env', 'API_KEY=not-a-real-key');
  site.write('report.html', hostile(sandbox.env.FUSEN_PORT, path.join(sandbox.project, '.env')));
  const review = await site.open('report.html', { title: 'Latency RCA' });
  expect(review.link).toContain(`http://fusen.localhost:${sandbox.env.FUSEN_PORT}/p/`);
  await expect(page).toHaveTitle(/^Latency RCA/);

  const output = review.frame.locator('#hostile');
  await expect(output).toHaveText(/shellStorage/);
  const got = JSON.parse(await output.textContent());

  expect(got.overview, 'the API').not.toMatch(/^status 200/);
  expect(got.openFile, 'opening a file').not.toMatch(/^status 200|API_KEY/);
  expect(got.pending, 'taking comments').not.toMatch(/^status 200/);
  expect(got.envFile, 'a hidden file next to the page').toMatch(/^status 404/);
  expect(got.shellDocument, 'the document around the page').toMatch(/^blocked/);
  expect(got.shellStorage, 'the storage around the page').toMatch(/^blocked/);
  await expect(review.card, 'a pin the page made up').toHaveCount(0);

  // The page is served from a port of its own, in a frame that may not take the tab elsewhere by itself.
  const frame = page.locator('#fusen-page');
  await expect(frame).toHaveAttribute(
    'src',
    new RegExp(String.raw`^http://fusen\.localhost:${sandbox.env.FUSEN_CONTENT_PORT}/c/`),
  );
  await expect(frame).toHaveAttribute('sandbox', /allow-top-navigation-by-user-activation/);
  await expect(frame).not.toHaveAttribute('sandbox', /allow-top-navigation(\s|$)/);
});
