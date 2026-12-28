import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { changedPages, PUBLIC_KEY } from '../scripts/indexnow-lib.mjs';

const HOME = 'https://a.example/';
const AGENTS = 'https://a.example/agents/';
const NEW = 'https://a.example/new/';

function sitemap(pages) {
  const entries = Object.entries(pages).map(
    ([url, date]) => `<url><loc>${url}</loc>${date ? `<lastmod>${date}</lastmod>` : ''}</url>`,
  );
  return `<urlset>${entries.join('')}</urlset>`;
}

test('search engines hear about new and changed pages, and about no other', () => {
  const before = sitemap({ [HOME]: '2026-12-01', [AGENTS]: '2026-12-01' });
  const after = sitemap({ [HOME]: '2026-12-01', [AGENTS]: '2026-12-28', [NEW]: '2026-12-28' });
  assert.deepEqual(changedPages(before, after), [AGENTS, NEW]);
  assert.deepEqual(changedPages(after, after), []);
});

test('a page counts as changed once the sitemap starts to say when it changed', () => {
  assert.deepEqual(changedPages(sitemap({ [HOME]: '' }), sitemap({ [HOME]: '2026-12-28' })), [HOME]);
});

test('a sitemap without pages is an error, not a site where nothing changed', () => {
  const online = sitemap({ [HOME]: '2026-12-01' });
  assert.throws(() => changedPages(online, sitemap({})), /lists no pages/);
});

test('the site serves the key that IndexNow checks', () => {
  assert.equal(fs.readFileSync(new URL(`../site/static/${PUBLIC_KEY}.txt`, import.meta.url), 'utf8'), PUBLIC_KEY);
});
