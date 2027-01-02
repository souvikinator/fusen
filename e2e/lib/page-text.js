import { expect } from '@playwright/test';

// The page the sharing and deleting tests share around.
export const reportPage = ({ version = 'v1', end = 'The end.', style = '', extra = '' } = {}) =>
  `<!doctype html><title>Latency RCA</title><style>body{font:16px/1.6 system-ui;margin:40px}${style}</style>
<h1 id="title">Latency RCA ${version}</h1>
<p id="first">The p99 latency spiked after the deploy.</p>
<p id="second">The queue backed up for an hour.</p>
<p id="end">${end}</p>
${extra}`;

// The parts of the page that are marked as changed, and no others. Each edit reloads the page, so this only uses checks
// that look again when a reload gets in their way.
export async function expectMarked(content, ...tags) {
  const marked = content.locator('[data-fusen-changed]');
  await expect(marked).toHaveCount(tags.length);
  for (const [index, tag] of tags.entries()) {
    await expect(marked.nth(index)).toHaveJSProperty('tagName', tag);
  }
}

// A note beside the cause in a wide window, out of the area its photo shows, and under it in a narrow one.
export const BESIDE = `<div style="display: flex; flex-wrap: wrap; column-gap: 200px">
<p id="cause" style="width: 440px">The tax service added a second lookup on 12 December.</p>
<p>Owner: the payments team.</p>
</div>`;
