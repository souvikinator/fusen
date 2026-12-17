import fs from 'node:fs';
import path from 'node:path';
import { pageLink, sleep, waitFor } from './e2e-lib.mjs';

const ANSWER = `### Where the time goes

About **38%** of requests take the slow path in \`checkout-api\`.

| Stage | p99 |
|:---|---:|
| Before | 0.4s |
| After | 2.4s |

1. Roll back the pool size.
2. Add a p95 line.

\`\`\`sh
kubectl rollout undo deploy/checkout
\`\`\`

Details: https://example.com/rca. [Bad](javascript:alert(1)) and <img src=x onerror=alert(1)> stay text.`;

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Card sizes</title>
<style>body{margin:0;font:16px/1.5 sans-serif} p{margin:0;padding:24px 40px} #right{text-align:right} .tall{height:1500px}</style>
</head><body>
<p id="left">Left words at the start of the page.</p>
<p id="right">Right words at the end.</p>
<table id="costs"><tr><td>Request from the app</td><td>4,594</td><td>$248</td></tr></table>
<p class="tall">A long section.</p>
<p id="bottom">Bottom words, low on the page.</p>
</body></html>`;

const SIZE_KEY = 'fusen:thread-size';
const isNear = (a, b) => Math.abs(a - b) < 1.5;

const boxOf = (shell) =>
  shell(
    `const r = q('.pop').getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height, corner: q('.pop .corner').className, view: { width: innerWidth, height: innerHeight }, bar: q('.toolbar').getBoundingClientRect().top }`,
  );

const openPin = async (shell, number) => {
  await shell(`q('.pop .hb[aria-label=Close]')?.click(); return 1`);
  await waitFor(async () => !(await shell(`return !!q('.pop')`)));
  await shell(`q('button.pin[aria-label="Comment ${number}"]').click(); return 1`);
  await waitFor(() => shell(`return !!q('.pop .corner')`));
};

async function dragCorner({ shell, mouse }, by) {
  const at = await shell(
    `const r = q('.pop .corner').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }`,
  );
  await mouse('mousePressed', at.x, at.y);
  await mouse('mouseMoved', at.x + by.x / 2, at.y + by.y / 2);
  await mouse('mouseMoved', at.x + by.x, at.y + by.y);
  await mouse('mouseReleased', at.x + by.x, at.y + by.y);
  await sleep(150);
  return boxOf(shell);
}

async function setUp({ tab, fusen, project, port }) {
  fs.writeFileSync(path.join(project, 'card.html'), PAGE);
  const opened = fusen('open', 'card.html', '--session', 'e2e', '--title', 'Card sizes');
  const url = opened.match(pageLink(port))[0];
  const id = url.match(/p_[0-9a-f]+/)[0];
  const post = async (fields) => {
    const response = await fetch(`http://127.0.0.1:${port}/api/pages/${id}/comments`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-fusen': '1' },
      body: JSON.stringify(fields),
    });
    const data = await response.json();
    return data.comment;
  };
  const left = await post({ body: 'Why is it slow?', anchor: { quote: 'Left words', selector: '#left' } });
  fusen('reply', left.id, ANSWER);
  await post({ body: 'And this one?', anchor: { quote: 'Right words at the end', selector: '#right' } });
  await post({ body: 'Down here', anchor: { quote: 'Bottom words', selector: '#bottom' } });
  await tab.navigate(url);
  await tab.shell(`localStorage.removeItem('${SIZE_KEY}'); return 1`);
  await tab.navigate(url);
  await waitFor(() => tab.shell(`return qa('button.pin').length === 3`));
  return { url, post };
}

async function markdownChecks({ check, tab }) {
  const { shell, cdp } = tab;
  await openPin(shell, 1);
  await waitFor(() => shell(`return !!q('.pop .md table')`));
  const shown = await shell(
    `const md = qa('.pop .body.md')[1]; return { heading: md.querySelector('.h')?.textContent, bold: md.querySelector('strong')?.textContent, code: md.querySelector('p code')?.textContent, cells: [...md.querySelectorAll('td')].map((td) => td.textContent), aligned: md.querySelector('td:last-child').style.textAlign, items: md.querySelectorAll('ol > li').length, block: md.querySelector('.mcode pre')?.textContent, links: [...md.querySelectorAll('a')].map((a) => [a.getAttribute('href'), a.target, a.rel]), images: md.querySelectorAll('img').length, text: md.textContent }`,
  );
  check(
    'an agent answer in markdown shows its heading, bold, code, table, list and code block',
    shown.heading === 'Where the time goes' &&
      shown.bold === '38%' &&
      shown.code === 'checkout-api' &&
      shown.cells.join(' ') === 'Before 0.4s After 2.4s' &&
      shown.aligned === 'right' &&
      shown.items === 2 &&
      shown.block === 'kubectl rollout undo deploy/checkout',
    JSON.stringify(shown),
  );
  check(
    'a link in a comment opens in a new tab, and only a web address becomes one',
    JSON.stringify(shown.links) === JSON.stringify([['https://example.com/rca', '_blank', 'noopener noreferrer']]),
    JSON.stringify(shown.links),
  );
  check(
    'markup in a comment stays text: no image, no script link',
    shown.images === 0 &&
      shown.text.includes('<img src=x onerror=alert(1)>') &&
      shown.text.includes('[Bad](javascript:'),
    shown.text,
  );
  await cdp('Browser.grantPermissions', {
    permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'],
    origin: new URL(await shell('return location.href')).origin,
  });
  await cdp('Page.bringToFront');
  await shell(`q('.pop .mcopy').click(); return 1`);
  const copied = await waitFor(() => shell(`return q('.pop .mcopy').classList.contains('copied')`));
  const clipboard = await shell('return await navigator.clipboard.readText()');
  check(
    'the copy button on a code block copies the code',
    copied && clipboard === 'kubectl rollout undo deploy/checkout',
    String(clipboard),
  );
  await shell(`tool('Comments').click(); return 1`);
  const preview = await waitFor(() =>
    shell(`return qa('.listpop .citem p').map((p) => p.textContent).find((text) => text.includes('time goes'))`),
  );
  check('the comment list shows the first line without markdown symbols', preview === 'Where the time goes', preview);
  await shell(`tool('Comments').click(); return 1`);
}

async function dragChecks({ check, tab }) {
  const { shell } = tab;
  await openPin(shell, 1);
  const start = await boxOf(shell);
  const grown = await dragCorner(tab, { x: 200, y: 120 });
  check(
    'dragging the corner grows the card; its top and the side by the pin stay put',
    start.corner.includes('right bottom') &&
      isNear(grown.left, start.left) &&
      isNear(grown.top, start.top) &&
      isNear(grown.width, start.width + 200) &&
      isNear(grown.height, start.height + 120),
    JSON.stringify({ start, grown }),
  );
  const huge = await dragCorner(tab, { x: 4000, y: 4000 });
  check(
    'dragged past the window, the card stops at its edge and above the toolbar',
    isNear(huge.left, start.left) && huge.right <= huge.view.width - 11 && huge.bottom <= huge.bar + 0.5,
    JSON.stringify(huge),
  );
  const tiny = await dragCorner(tab, { x: -4000, y: -4000 });
  check(
    'dragged inward, the card stops at its smallest size',
    isNear(tiny.width, 280) && isNear(tiny.height, 220) && isNear(tiny.left, start.left) && isNear(tiny.top, start.top),
    JSON.stringify(tiny),
  );
  return dragCorner(tab, { x: 160, y: 140 });
}

async function leftChecks({ check, tab, chosen }) {
  const { shell } = tab;
  await openPin(shell, 2);
  const other = await boxOf(shell);
  check(
    'another thread opens at the size you chose',
    isNear(other.width, chosen.width) && isNear(other.height, chosen.height),
    JSON.stringify({ chosen, other }),
  );
  check(
    'a card on the left of its pin has its corner on the left',
    other.corner.includes('left') &&
      other.right < (await shell(`return q('button.pin[aria-label="Comment 2"]').getBoundingClientRect().left`)),
    JSON.stringify(other),
  );
  const wider = await dragCorner(tab, { x: -120, y: 0 });
  check(
    'a card on the left grows to the left, its right side fixed',
    isNear(wider.right, other.right) && isNear(wider.width, other.width + 120),
    JSON.stringify({ other, wider }),
  );
  const atEdge = await dragCorner(tab, { x: -4000, y: 0 });
  check(
    'grown to the left edge, it stops there',
    isNear(atEdge.left, 8) && isNear(atEdge.right, other.right),
    JSON.stringify(atEdge),
  );
  const rowHeights = () => shell(`return qa('.pop .msg').map((row) => Math.round(row.getBoundingClientRect().height))`);
  const packed = await rowHeights();
  const taller = await dragCorner(tab, { x: 0, y: 200 });
  const after = await rowHeights();
  check(
    'a taller card keeps each message its own height, the space left below them',
    taller.height > atEdge.height + 150 && JSON.stringify(after) === JSON.stringify(packed),
    JSON.stringify({ packed, after, heights: [atEdge.height, taller.height] }),
  );
}

async function quoteChecks({ check, tab, post }) {
  const { shell, inPage, cdp, pressKey } = tab;
  await shell(`q('.pop .hb[aria-label=Close]')?.click(); return 1`);
  await inPage(
    `const cells = document.querySelectorAll('#costs td'); const range = document.createRange(); range.setStart(cells[0].firstChild, 0); range.setEnd(cells[2].firstChild, cells[2].firstChild.length); getSelection().removeAllRanges(); getSelection().addRange(range); document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); return 1`,
  );
  await waitFor(() => shell(`return !!q('.bubble')`));
  await shell(`q('.bubble').click(); return 1`);
  const label = await waitFor(() => shell(`return q('.pop textarea') && q('.pop .quote')?.textContent`));
  check(
    'a quote across table cells keeps a space between the cells',
    label === '“Request from the app 4,594 $248”',
    label,
  );
  await shell(`q('.pop textarea').focus(); return 1`);
  await cdp('Input.insertText', { text: 'Across the cells' });
  await pressKey('Enter');
  check('its pin finds the cells again', await waitFor(() => shell(`return qa('button.pin').length === 4`)));
  await post({ body: 'Quoted the old way', anchor: { quote: 'the app4,594', selector: '#costs' } });
  check(
    'a quote saved the old way, cells run together, still finds its place',
    await waitFor(() => shell(`return qa('button.pin').length === 5`)),
  );
}

async function bottomChecks({ check, tab }) {
  const { shell, inPage } = tab;
  await shell(`localStorage.removeItem('${SIZE_KEY}'); return 1`);
  await inPage(`document.getElementById('bottom').scrollIntoView({ block: 'end' }); return 1`);
  await waitFor(async () => (await inPage('return scrollY')) > 500);
  await openPin(shell, 3);
  const low = await boxOf(shell);
  check('a card pushed up by the window bottom has its corner on top', low.corner.includes('top'), JSON.stringify(low));
  const taller = await dragCorner(tab, { x: 0, y: -150 });
  check(
    'it grows upward, its bottom fixed',
    isNear(taller.bottom, low.bottom) && isNear(taller.height, low.height + 150),
    JSON.stringify({ low, taller }),
  );
  const shorter = await dragCorner(tab, { x: 0, y: 4000 });
  check(
    'shrunk, it stays on the window bottom instead of floating up',
    isNear(shorter.bottom, low.bottom) && shorter.height <= taller.height,
    JSON.stringify(shorter),
  );
}

async function keyChecks({ check, tab, url, chosen }) {
  const { shell, pressKey, navigate } = tab;
  await shell(
    `localStorage.setItem('${SIZE_KEY}', JSON.stringify({ width: ${chosen.width}, height: ${chosen.height} })); return 1`,
  );
  await navigate(url);
  await waitFor(() => shell(`return qa('button.pin').length === 3`));
  await openPin(shell, 1);
  const kept = await boxOf(shell);
  check(
    'the size is kept after a reload',
    isNear(kept.width, chosen.width) && isNear(kept.height, chosen.height),
    JSON.stringify(kept),
  );
  await shell(`q('.pop .corner').focus(); return 1`);
  await pressKey('ArrowRight');
  await pressKey('ArrowDown');
  const keyed = await boxOf(shell);
  check(
    'arrow keys on the corner resize the card',
    isNear(keyed.width, kept.width + 24) && isNear(keyed.height, kept.height + 24),
    JSON.stringify(keyed),
  );
  await pressKey('Home');
  const home = await waitFor(async () => {
    const box = await boxOf(shell);
    return isNear(box.width, 320) && box;
  });
  check('Home on the corner puts the card back to its own size', Boolean(home), JSON.stringify(home));
  await dragCorner(tab, { x: 100, y: 100 });
  await shell(`q('.pop .corner').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); return 1`);
  const reset = await waitFor(async () => {
    const box = await boxOf(shell);
    return isNear(box.width, 320) && box;
  });
  check(
    'double-clicking the corner puts it back too, and forgets the size',
    Boolean(reset) && (await shell(`return localStorage.getItem('${SIZE_KEY}')`)) === null,
    JSON.stringify(reset),
  );
}

export async function threadCard({ check, tab, fusen, project, port }) {
  const { url, post } = await setUp({ tab, fusen, project, port });
  await markdownChecks({ check, tab });
  const chosen = await dragChecks({ check, tab });
  await leftChecks({ check, tab, chosen });
  await bottomChecks({ check, tab });
  await keyChecks({ check, tab, url, chosen });
  await quoteChecks({ check, tab, post });
  await tab.shot('08-thread-card');
}
