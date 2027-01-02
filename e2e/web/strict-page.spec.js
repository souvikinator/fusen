// Pages whose own security policy names the scripts and styles they accept, as some skills that write pages add.
import { createHash } from 'node:crypto';
import { expect, test } from '../lib/web-fixtures.js';

const hashOf = (text) => `'sha256-${createHash('sha256').update(text).digest('base64')}'`;

const STYLE = 'h1 { color: navy; }';
const SCRIPT = "document.getElementById('note').textContent = 'The script of the page ran.';";
const POLICIES = {
  'a rule for its scripts': `default-src 'none'; script-src ${hashOf(SCRIPT)}; style-src ${hashOf(STYLE)}`,
  'one rule for everything': `default-src ${hashOf(SCRIPT)} ${hashOf(STYLE)}`,
};

function strictPage(policy, heading) {
  return `<!doctype html><html><head><meta charset="utf-8"><title>Strict</title>
<meta http-equiv="Content-Security-Policy" content="${policy}"><style>${STYLE}</style></head>
<body><h1>${heading}</h1><p id="note">Not yet.</p><script>${SCRIPT}</script></body></html>`;
}

for (const [rule, policy] of Object.entries(POLICIES)) {
  test(`a page with ${rule}, which accepts only its own scripts and styles, can be commented on`, async ({ site }) => {
    site.write('strict.html', strictPage(policy, 'Costs by month'));
    const review = await site.open('strict.html');
    await expect(review.frame.locator('#note')).toHaveText('The script of the page ran.');

    await review.leave('Say by quarter', { on: 'h1' });
    await expect(review.pins).toHaveCount(1);
    const hasPhoto = async () => {
      const thread = await review.thread('Say by quarter');
      return Boolean(thread.photo);
    };
    await expect.poll(hasPhoto, 'it has a photo').toBe(true);
    await review.open();
    await expect(review.pins).toHaveCount(1);

    site.write('strict.html', strictPage(policy, 'Costs by quarter'));
    const changed = review.frame.locator('[data-fusen-changed]');
    await expect(changed).toHaveText('Costs by quarter');
    await expect(changed).toHaveCSS('outline-style', 'solid');
  });
}
