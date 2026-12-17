import fs from 'node:fs';
import path from 'node:path';
import { waitFor } from './e2e-lib.mjs';

async function changesPill({ tab, check, project, page }) {
  const { shell, inPage } = tab;
  fs.writeFileSync(
    path.join(project, 'report.html'),
    page('v2').replace('The end.', 'The end. Fixed by rolling back.'),
  );
  const reloaded = await waitFor(
    async () => (await inPage(`return document.getElementById('title').textContent`)) === 'Latency RCA v2',
    6000,
  );
  check('file edit reloads the framed page', reloaded);
  const pill = await waitFor(() => shell(`return q('.pill .pill-main')?.textContent ?? ''`), 4000);
  check('changes pill counts what changed', /[23] changes/.test(pill || ''), pill);
  const steps = Number(/\d+/.exec(pill)[0]);
  for (let step = 1; step <= steps; step++) {
    await shell(`q('.pill .pill-main').click(); return 1`);
    await waitFor(() => shell(`return q('.pill .pill-main').textContent.includes('${step} of')`));
  }
  check(
    'stepping through changes scrolls the page',
    await waitFor(async () => (await inPage(`return scrollY`)) > 0),
    `${await inPage(`return scrollY`)} after ${steps} steps`,
  );
  check('pins come back after the reload', await waitFor(() => shell(`return qa('button.pin').length === 1`)));
  await shell(`q('.pill .hb').click(); return 1`);
  await inPage(`scrollTo(0, 0); return 1`);
}

async function menuByMouse({ tab, check, focused, menuRows, readMenuOpen, openMenu, menuGone, isThemeRow }) {
  const { shell, click, pressKey } = tab;
  await openMenu();
  const rows = await menuRows();
  check(
    'the ⋯ menu has the page colours, Hide toolbar, and fusen last under a line, marked as opening a new tab',
    (await readMenuOpen()) &&
      rows.length === 3 &&
      isThemeRow(rows[0]) &&
      rows[1] === 'Hide toolbar' &&
      rows[2] === 'fusen' &&
      (await shell(
        `const site = qa('.menu [role=menuitem]')[2]; return site.previousElementSibling?.tagName === 'HR' && site.getAttribute('aria-label') === 'fusen website (opens in a new tab)' && site.querySelectorAll('.ic').length === 2 && !q('.menu a')`,
      )),
    rows.join(' | '),
  );
  check(
    'the ⋯ button is a menu button',
    (await shell(`return tool('More').getAttribute('aria-haspopup')`)) === 'menu' &&
      (await shell(`return qa('.menu > button').every((row) => row.getAttribute('role') === 'menuitem')`)),
  );
  await pressKey('Escape');
  check('Escape closes the ⋯ menu', await menuGone());
  check(
    'a mouse click on ⋯ does not move focus into the rows',
    await (async () => {
      const at = await shell(
        `const r = tool('More').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }`,
      );
      await click(at.x, at.y);
      const hasMenu = Boolean(await waitFor(() => shell(`return !!q('.menu')`)));
      return hasMenu && (await focused()) === 'More';
    })(),
    await focused(),
  );
  await pressKey('Escape');
  await menuGone();
}

async function menuByKeys({ tab, check, focused, menuGone, isThemeRow }) {
  const { shell, pressKey } = tab;
  await shell(`tool('More').focus(); return 1`);
  await pressKey('ArrowDown');
  check(
    'ArrowDown on ⋯ opens the menu and focuses the first row',
    await waitFor(async () => isThemeRow(await focused())),
    await focused(),
  );
  await pressKey('ArrowDown');
  const secondRow = await focused();
  await pressKey('ArrowUp');
  await pressKey('ArrowUp');
  const wrapped = await focused();
  await pressKey('Home');
  const firstRow = await focused();
  await pressKey('End');
  const lastRow = await focused();
  check(
    'arrow keys move through the rows, wrapping; Home and End jump',
    secondRow === 'Hide toolbar' && wrapped === 'fusen' && isThemeRow(firstRow) && lastRow === 'fusen',
    JSON.stringify({ secondRow, wrapped, firstRow, lastRow }),
  );
  await pressKey('Escape');
  check(
    'Escape from a row closes the menu and puts focus back on ⋯',
    (await menuGone()) && (await waitFor(async () => (await focused()) === 'More')),
    await focused(),
  );
  await pressKey('Enter');
  check(
    'Enter on ⋯ opens the menu and focuses the first row',
    await waitFor(async () => isThemeRow(await focused())),
    await focused(),
  );
  await pressKey('End');
  await pressKey('ArrowUp');
  check('Hide toolbar sits just above fusen', (await focused()) === 'Hide toolbar', await focused());
  await pressKey('Enter');
  check(
    'picking Hide toolbar from the keyboard focuses Show the toolbar',
    (await waitFor(() => shell(`return !!q('.toolbar.folded')`))) &&
      (await waitFor(async () => (await focused()) === 'Show the toolbar')),
    await focused(),
  );
  await pressKey('Enter');
  check(
    'Enter on Show the toolbar brings it back, with focus on ⋯',
    (await waitFor(() => shell(`return !q('.toolbar.folded') && !!tool('More')`))) &&
      (await waitFor(async () => (await focused()) === 'More')),
    await focused(),
  );
}

async function menuAndShare({ tab, check, openMenu }) {
  const { shell } = tab;
  await openMenu();
  await shell(`tool('Share').click(); return 1`);
  check(
    'opening Share closes the ⋯ menu',
    await waitFor(async () => !(await shell(`return !!q('.menu')`)) && (await shell(`return !!q('.panel.sharep')`))),
  );
  await openMenu();
  check('opening the ⋯ menu closes Share', await waitFor(async () => !(await shell(`return !!q('.panel.sharep')`))));
  await shell(`btn('Hide toolbar').click(); return 1`);
  check(
    'hiding the toolbar folds it to the grip, the status and a way back',
    await waitFor(() =>
      shell(
        `return !!q('.toolbar.folded') && !q('.menu') && !tool('Comment') && !!q('.toolbar .status') && !!tool('Show the toolbar')`,
      ),
    ),
  );
  await shell(`tool('Show the toolbar').click(); return 1`);
  check(
    'the unfold button brings the toolbar back',
    await waitFor(() => shell(`return !q('.toolbar.folded') && !!tool('Comment') && !!tool('More')`)),
  );
}

async function darkPage({ tab, check, menuRows, openMenu }) {
  const { shell, inPage, shot } = tab;
  const toDark = async () => {
    await openMenu();
    const choices = await menuRows();
    if (choices.includes('Dark page')) {
      await shell(`btn('Dark page').click(); return 1`);
    } else {
      await openMenu();
    }
    await waitFor(async () => (await shell(`return q('.ui').dataset.theme`)) === 'dark');
  };
  await toDark();
  check('picking a row closes the ⋯ menu', !(await shell(`return !!q('.menu')`)));
  const frameFilter = await shell(`return document.querySelector('#fusen-page').style.filter`);
  check(
    'a dark page darkens the framed page',
    (await inPage(`return document.documentElement.hasAttribute('data-fusen-invert')`)) === true &&
      frameFilter.includes('invert'),
    frameFilter,
  );
  check('the shell turns dark too', (await shell(`return q('.ui').dataset.theme`)) === 'dark');
  await shot('03-desktop-dark');
  await openMenu();
  await shell(`btn('Light page').click(); return 1`);
  check(
    'a light page leaves the page alone',
    await waitFor(async () => (await shell(`return document.querySelector('#fusen-page').style.filter`)) === ''),
  );
}

async function moveBar({ tab, check, shellURL }) {
  const { shell, navigate, mouse, pressKey } = tab;
  const barBox = () => shell(`return q('.toolbar').getBoundingClientRect().toJSON()`);
  const barHome = await barBox();
  await shell(`q('.toolbar .grip').focus(); return 1`);
  for (let nudge = 0; nudge < 30; nudge += 1) {
    await pressKey('ArrowUp');
  }
  const moved = await waitFor(async () => {
    const box = await barBox();
    return box.top < 100;
  });
  const raised = await barBox();
  check('arrow keys on the grip move the toolbar', moved, `${barHome.top} -> ${raised.top}`);
  await shell(`tool('Comments').click(); return 1`);
  check(
    'with the toolbar at the top, its pop-ups open below it',
    await waitFor(() =>
      shell(
        `const b = q('.toolbar').getBoundingClientRect(); const list = q('.listpop')?.getBoundingClientRect(); return !!list && list.top >= b.bottom`,
      ),
    ),
  );
  await shell(`tool('Comments').click(); return 1`);
  const grip = await shell(
    `const r = q('.toolbar .grip').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }`,
  );
  await mouse('mousePressed', grip.x, grip.y);
  await mouse('mouseMoved', grip.x + 200, grip.y + 300);
  await mouse('mouseMoved', grip.x + 400, grip.y + 500);
  await mouse('mouseReleased', grip.x + 400, grip.y + 500);
  const dragged = await barBox();
  check(
    'dragging the grip moves the toolbar, and it stays where it is dropped',
    Math.abs(dragged.left - raised.left - 400) < 30 && Math.abs(dragged.top - raised.top - 500) < 30,
    JSON.stringify({ raised, dragged }),
  );
  await navigate(shellURL);
  const isWhereDropped = (box) => Math.abs(box.left - dragged.left) < 2 && Math.abs(box.top - dragged.top) < 2;
  const kept = await waitFor(async () => isWhereDropped(await barBox()));
  check(
    'the toolbar stays where it was dropped after a reload',
    kept,
    JSON.stringify({ dragged, now: await barBox() }),
  );
  await shell(`q('.toolbar .grip').focus(); return 1`);
  await pressKey('Home');
  check(
    'Home on the grip puts the toolbar back',
    await waitFor(async () => {
      const back = await barBox();
      return Math.abs(back.left - barHome.left) < 2 && Math.abs(back.top - barHome.top) < 2;
    }),
  );
}

export async function toolbar(world) {
  await changesPill(world);
  await menuByMouse(world);
  await menuByKeys(world);
  await menuAndShare(world);
  await darkPage(world);
  await moveBar(world);
}
