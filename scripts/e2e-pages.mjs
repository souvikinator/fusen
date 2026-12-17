import fs from 'node:fs';
import path from 'node:path';
import { sleep, waitFor } from './e2e-lib.mjs';

export async function pagesAndHome({ tab, check, fusen, api, project, port: PORT, site: SITE, shellURL }) {
  const { cdp, shell, inPage, shot, navigate, click, pressKey, typeText } = tab;
  await cdp('Page.navigate', { url: shellURL });
  await waitFor(() => shell(`return qa('button.pin').length >= 1`), 6000);
  await inPage(`document.getElementById('other').click(); return 1`);
  check('leaving the page shows the way back', await waitFor(() => shell(`return !!q('.away')`), 4000));
  check('pins hide on another page', (await shell(`return qa('button.pin').length`)) === 0);
  await shell(`q('.away').click(); return 1`);
  check(
    'back to the page brings its pins back',
    await waitFor(() => shell(`return qa('button.pin').length >= 1 && !q('.away')`), 5000),
  );

  await shell(`q('.toolbar .tool.on')?.click(); return 1`);
  const leadNow = await inPage(
    `const r = document.getElementById('lead').getBoundingClientRect(); return { x: r.left + 60, y: r.top + 8 }`,
  );
  await click(leadNow.x, leadNow.y);
  await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'c', code: 'KeyC', text: 'c' });
  await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'c', code: 'KeyC' });
  await sleep(200);
  check(
    'a key the page handles is not a fusen shortcut',
    (await inPage(`return document.documentElement.dataset.fusenMode ?? 'browse'`)) === 'browse',
  );

  fs.writeFileSync(path.join(project, 'old.html'), '<p>old</p>');
  const old = fusen('open', 'old.html', '--session', 'e2e').match(/p_[0-9a-f]+/)[0];
  await navigate(shellURL);
  await pressKey('p');
  check(
    'P opens Pages, with the search box focused',
    await waitFor(() => shell(`return qa('.pal .item').length >= 2 && R.activeElement === q('.pal input')`)),
  );
  check(
    'the Pages footer ends with the fusen mark and the version, linking to the website in a new tab',
    await shell(
      `const brand = q('.pal .foot .brand'); return brand === q('.pal .foot').lastElementChild && brand.tagName === 'A' && brand.href === ${JSON.stringify(SITE)} && brand.target === '_blank' && brand.rel === 'noopener' && brand.querySelector('.v')?.textContent.length > 0 && named(brand).endsWith(', website (opens in a new tab)')`,
    ),
    await shell(`return named(q('.pal .foot .brand'))`),
  );
  const longVersion = await shell(`
  const foot = q('.pal .foot');
  const version = foot.querySelector('.brand .v');
  const was = version.textContent;
  version.textContent = 'dev-f42cbd1-dirty-20261214061809-with-a-long-tail-for-good-measure';
  const oneLine = (hint) => [...hint.childNodes]
    .filter((node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim())
    .every((text) => { const range = document.createRange(); range.selectNodeContents(text); return range.getClientRects().length === 1; });
  const hints = qa('.pal .foot .act');
  const result = {
    hints: hints.map((hint) => hint.textContent.trim()),
    wrapped: hints.filter((hint) => !oneLine(hint)).map((hint) => hint.textContent.trim()),
    shortened: version.scrollWidth > version.clientWidth,
    fits: foot.scrollWidth <= foot.clientWidth,
  };
  version.textContent = was;
  return result;
`);
  check(
    'a long version is cut short with … and the key hints beside it stay on one line',
    longVersion.hints.length >= 2 && longVersion.wrapped.length === 0 && longVersion.shortened && longVersion.fits,
    JSON.stringify(longVersion),
  );
  await typeText('old.html');
  check(
    'search narrows the list to the match and lights it',
    await waitFor(() =>
      shell(`return qa('.pal .item').length === 1 && q('.pal .item.sel .file')?.textContent === 'old.html'`),
    ),
  );
  await shell(`q('.pal .item.sel .bin').click(); return 1`);
  check(
    'its bin asks first, in the row',
    await waitFor(() => shell(`return (q('.pal .item.asking .tt')?.textContent ?? '').startsWith('Remove “')`)),
  );
  await pressKey('Enter');
  const gone = await waitFor(async () => {
    const overview = await api('/api/overview');
    const isListed = await shell(`return qa('.pal .item').length > 0`);
    return overview.pages.every((listed) => listed.id !== old) && !isListed;
  }, 4000);
  check('Enter removes it from fusen, and its row closes up', gone);
  check('its file stays', fs.existsSync(path.join(project, 'old.html')));
  await pressKey('Escape');
  check(
    'Escape clears the search first',
    await waitFor(() => shell(`return !!q('.pal') && q('.pal input').value === '' && qa('.pal .item').length >= 1`)),
  );
  await pressKey('Escape');
  check('then closes Pages', await waitFor(() => shell(`return !q('.pal')`)));

  await shell('window.__stale = true; return 1');
  await cdp('Page.navigate', { url: `http://fusen.localhost:${PORT}/` });
  check(
    'the home page is Pages itself, with every page and nothing to close',
    await waitFor(() =>
      shell(
        `return !window.__stale && qa('.pal.page .item').length >= 1 && !q('.palette .scrim') && !q('.toolbar') && !qa('.pal .foot .act').some((hint) => hint.textContent.includes('Close'))`,
      ),
    ),
  );
  const docsURL = JSON.stringify(new URL('introduction/', SITE).href);
  check(
    'its Docs link opens the website in a new tab',
    await shell(`const docs = q('.home-docs'); return docs?.href === ${docsURL} && docs.target === '_blank'`),
  );
  await shot('06-home');
  await pressKey('Escape');
  check('Escape leaves the home page as it is', await shell(`return !!q('.pal.page')`));
  await shell(`q('.pal.page input').focus(); return 1`);
  await typeText('Latency');
  await waitFor(() => shell(`return qa('.pal.page .item').length === 1`));
  await shell('window.__stale = true; return 1');
  await pressKey('Enter');
  check(
    'Enter opens the page in the same tab',
    await waitFor(() =>
      shell(`return !window.__stale && location.href === ${JSON.stringify(shellURL)} && !!q('.toolbar')`),
    ),
    await shell('return location.href'),
  );
}
