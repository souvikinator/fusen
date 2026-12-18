import fs from 'node:fs';
import path from 'node:path';
import { guestDeletes, ownerDeletes } from './e2e-delete.mjs';
import { connect, driverFor, faces, pageLink, peopleRows, sleep, waitFor } from './e2e-lib.mjs';

const facesAndInitials = (driver) => faces(driver, { withInitials: true });

async function sharePanel({ tab, check, footer }) {
  const { shell, shot } = tab;
  await shell(`tool('Share').click(); return 1`);
  await waitFor(async () => {
    const now = await footer();
    return now.version !== undefined;
  }, 9000);
  const fresh = await footer();
  check(
    'Share: never published, the footer says so and has nothing to publish',
    fresh.version === 'Not published yet' &&
      fresh.note === 'Turn on a place to share it' &&
      !(await shell(`return !!btn('Publish update')`)),
    JSON.stringify(fresh),
  );
  check(
    'Share: Download is an icon in the head',
    await shell(
      `return !!q('.panel-head a[aria-label="Download the HTML"]')?.getAttribute('href').endsWith('/download')`,
    ),
  );
  check(
    'Share: each place has a switch',
    await shell(
      `return ['Same wifi', 'Cloudflare', 'GitHub gist'].every((name) => !!q('button.switch[role=switch][aria-label="' + name + '"]'))`,
    ),
  );
  await shot('04-desktop-share');
}

async function publishOnWifi({ tab, check, port: PORT, footer, wifiSwitch, confirmText }) {
  const { shell } = tab;
  await shell(`${wifiSwitch}.click(); return 1`);
  check(
    'turning wifi on asks first, with which version and how long the link works',
    await waitFor(
      async () =>
        /Publishes version 1 here/.test(await confirmText()) &&
        (await shell(`return !!q('.confirm label.expiry select')`)),
      9000,
    ),
    await confirmText(),
  );
  check('nothing is out until Publish', await shell(`return !q('.linkrow')`));
  await shell(`q('.confirm .btn.ink').click(); return 1`);
  const link = await waitFor(() => shell(`return q('.linkrow input')?.value ?? ''`), 5000);
  check(
    'publishing on wifi gives a link',
    new RegExp(String.raw`^http://[\d.]+:${PORT + 1}/s/`).test(link || ''),
    link,
  );
  check(
    'the place is on, and the footer says Version 1',
    await waitFor(async () => {
      const isOn = Boolean(await shell(`return ${wifiSwitch}.getAttribute('aria-checked') === 'true'`));
      const now = await footer();
      return isOn && now.version === 'Version 1';
    }),
    JSON.stringify(await footer()),
  );
  check('the Share tool shows the page is live', await shell(`return tool('Share').classList.contains('sharing')`));
  check(
    'the QR code is hidden until asked for',
    await shell(
      `return !q('.qr') && q('.linkrow button[aria-label="QR code"]').getAttribute('aria-pressed') === 'false'`,
    ),
  );
  await shell(`q('.linkrow button[aria-label="QR code"]').click(); return 1`);
  check(
    'the QR button shows the code and stays pressed',
    await waitFor(() =>
      shell(`return !!q('.qr') && q('.linkrow button[aria-label="QR code"]').getAttribute('aria-pressed') === 'true'`),
    ),
  );
  const decoded = await shell(`
    if (!('BarcodeDetector' in window)) return 'no BarcodeDetector';
    const svg = q('.qr'); if (!svg) return 'no qr';
    const image = new Image();
    image.src = 'data:image/svg+xml,' + encodeURIComponent(new XMLSerializer().serializeToString(svg));
    await image.decode();
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 400;
    canvas.getContext('2d').drawImage(image, 0, 0, 400, 400);
    const found = await new BarcodeDetector({ formats: ['qr_code'] }).detect(canvas);
    return found[0]?.rawValue ?? 'unreadable';`);
  check('the QR code scans as the link', decoded === link || decoded === 'no BarcodeDetector', decoded);
  await shell(`q('.linkrow button[aria-label="QR code"]').click(); return 1`);
  check('the QR button hides it again', await waitFor(() => shell(`return !q('.qr')`)));
  await shell(`btn('Copy').click(); return 1`);
  check(
    'Copy says it copied (or points at the box)',
    await waitFor(() =>
      shell(`return btn('Copied') !== undefined || /Copy the link/.test(q('.toast')?.textContent ?? '')`),
    ),
  );
  const until = () => shell(`return q('.pb .meta span')?.textContent ?? ''`);
  const before = await until();
  await shell(
    `const select = q('.pb .meta select'); select.value = '30d'; select.dispatchEvent(new Event('change', { bubbles: true })); return 1`,
  );
  check(
    'Change moves when the link stops working',
    await waitFor(async () => {
      const text = await until();
      return text !== before && text.startsWith('Works until');
    }),
    `${before} -> ${await until()}`,
  );
  return link;
}

async function editAfterPublishing({ tab, check, project, page, footer }) {
  const { shell, inPage } = tab;
  fs.writeFileSync(path.join(project, 'report.html'), page('v2').replace('The end.', 'The end. Rolled back at 15:40.'));
  check(
    'an edit after publishing shows as not published: a dot on Share, a count in the panel',
    await waitFor(async () => {
      const hasDot = Boolean(await shell(`return !!tool('Share').querySelector('.pdot')`));
      const now = await footer();
      return hasDot && (now.note ?? '').endsWith('not published');
    }, 8000),
    JSON.stringify(await footer()),
  );
  await shell(`tool('Share').click(); return 1`);
  check(
    'with Share closed, a pill by the toolbar says what is not published',
    await waitFor(() => shell(`return !!unpublishedPill()?.querySelector('.btn.ink')`)),
    await shell(`return qa('.pill').map((pill) => pill.textContent).join(' | ')`),
  );
  await shell(`unpublishedPill().querySelector('.btn.ink').click(); return 1`);
  check(
    'Publish in the pill sends the update, and the dot goes',
    await waitFor(() => shell(`return !unpublishedPill() && !tool('Share').querySelector('.pdot')`), 9000),
  );
  await shell(`tool('Share').click(); return 1`);
  check(
    'the footer shows Version 2, up to date',
    await waitFor(async () => {
      const now = await footer();
      return now.version === 'Version 2' && now.note === 'Up to date';
    }, 6000),
    JSON.stringify(await footer()),
  );

  const published = page('v2').replace('The end.', 'The end. Rolled back at 15:40.');
  fs.writeFileSync(path.join(project, 'report.html'), published.replace('.tall{', 'h1{color:green} .tall{'));
  check(
    'a style-only edit still shows as not published',
    await waitFor(async () => {
      const hasDot = Boolean(await shell(`return !!tool('Share').querySelector('.pdot')`));
      const now = await footer();
      return hasDot && (now.note ?? '').endsWith('not published');
    }, 8000),
    JSON.stringify(await footer()),
  );
  check(
    'the restyled heading is marked, and only it',
    await waitFor(
      async () =>
        (await inPage(`return [...document.querySelectorAll('[data-fusen-changed]')].map((e) => e.tagName).join()`)) ===
        'H1',
    ),
    await inPage(`return [...document.querySelectorAll('[data-fusen-changed]')].map((e) => e.tagName).join()`),
  );
  fs.writeFileSync(path.join(project, 'report.html'), published);
  check(
    'undoing the style edit makes the page up to date again',
    await waitFor(async () => {
      const now = await footer();
      return now.note === 'Up to date';
    }, 8000),
    JSON.stringify(await footer()),
  );
}

async function turnOffAndOn({ tab, check, footer, wifiSwitch, confirmText }) {
  const { shell } = tab;
  await shell(`${wifiSwitch}.click(); return 1`);
  check(
    'turning a place off asks first',
    await waitFor(
      async () =>
        /lose the page/.test(await confirmText()) && (await shell(`return Boolean(q('.confirm.off .btn.danger'))`)),
    ),
  );
  await shell(`q('.confirm.off .btn.danger').click(); return 1`);
  check(
    'Turn off takes the link away',
    await waitFor(async () => {
      const isOff = Boolean(
        await shell(`return !q('.linkrow') && ${wifiSwitch}.getAttribute('aria-checked') === 'false'`),
      );
      const now = await footer();
      return isOff && now.note === 'Not shared anywhere';
    }),
  );
  await shell(`${wifiSwitch}.click(); return 1`);
  check(
    'turning a place on again for the same page keeps its version',
    await waitFor(async () => /Publishes version 2 here/.test(await confirmText()), 9000),
    await confirmText(),
  );
  await shell(`q('.confirm .btn.ink').click(); return 1`);
  const link = await waitFor(() => shell(`return q('.linkrow input')?.value ?? ''`), 5000);
  check(
    'the page can be shared again after turning it off',
    /^http:\/\/[\d.]+:/.test(link || ''),
    link ||
      JSON.stringify(
        await shell(`return { toast: q('.toast')?.textContent ?? '', confirm: q('.confirm')?.textContent ?? '' }`),
      ),
  );
  const again = await footer();
  check('and it is still version 2', again.version === 'Version 2', JSON.stringify(again));
  return link;
}

async function leakyPage({ tab, check, fusen, project, port: PORT, shellURL, wifiSwitch, hasWifi }) {
  const { shell, navigate } = tab;
  fs.writeFileSync(
    path.join(project, 'leaky.html'),
    `<link rel="stylesheet" href="missing.css"><p>token sk-${'a1B2'.repeat(10)}</p>`,
  );
  const leakyURL = fusen('open', 'leaky.html', '--session', 'e2e').match(pageLink(PORT))[0];
  await navigate(leakyURL);
  await shell(`tool('Share').click(); return 1`);
  await waitFor(() => shell(`return !!${wifiSwitch}`), 9000);
  if (hasWifi) {
    await shell(`${wifiSwitch}.click(); return 1`);
    check(
      'a page with a secret shows the alert and its tick before it goes out',
      await waitFor(
        () =>
          shell(
            `return !!q('.confirm .alert input[type=checkbox]') && /secrets/.test(q('.confirm .alert').textContent)`,
          ),
        9000,
      ),
    );
    check('Publish is grey until the tick', await shell(`return q('.confirm .btn.ink').disabled`));
    await shell(`q('.confirm .alert input[type=checkbox]').click(); return 1`);
    check(
      'ticking the check frees Publish',
      await waitFor(() => shell(`return q('.confirm .btn.ink').disabled === false`)),
    );
    await shell(`q('.confirm .btn.ink').click(); return 1`);
    check(
      'publishing says a missing local file was left out',
      await waitFor(
        () => shell(`return /Published version 1 · 1 reference left out/.test(q('.toast')?.textContent ?? '')`),
        9000,
      ),
      await shell(`return q('.toast')?.textContent ?? ''`),
    );
  }
  await navigate(shellURL);
}

async function guestOpensLink({ tab, check, shellURL, chrome, shots, link }) {
  const { cdp, shell, inPage, navigate, pressKey } = tab;
  const ownerTab = driverFor(await connect(await chrome.newTab()), shots);
  await ownerTab.start();
  await ownerTab.cdp('Page.navigate', { url: shellURL });
  await waitFor(() => ownerTab.shell(`return !!q('.toolbar')`));
  check(
    'alone on a page, the owner sees no faces',
    (await facesAndInitials(ownerTab)) === '',
    await facesAndInitials(ownerTab),
  );
  await cdp('Page.bringToFront');
  await navigate(link);
  check(
    'a guest sees the owner is here',
    await waitFor(async () => (await facesAndInitials(tab)) === '2 here: you, Owner / O'),
    await facesAndInitials(tab),
  );
  const guestSees = await peopleRows(tab);
  check(
    "a guest's people list shows them first, then the owner on their computer",
    guestSees.join(' | ') === 'Y You Here now | O Owner On their computer',
    guestSees.join(' | '),
  );
  check(
    'the owner sees the guest come, with a note',
    await waitFor(
      async () =>
        (await facesAndInitials(ownerTab)) === '2 here: you, Guest / G' &&
        (await ownerTab.shell(`return q('.toast')?.textContent.includes('Guest opened the page')`)),
    ),
    `${await facesAndInitials(ownerTab)} · ${await ownerTab.shell(`return q('.toast')?.textContent ?? 'no toast'`)}`,
  );
  const guestFrame = await shell(`return document.querySelector('#fusen-page').getAttribute('sandbox')`);
  check('guest copy framed with no origin', guestFrame && !guestFrame.includes('allow-same-origin'), guestFrame);
  const guestHostile = await waitFor(() => inPage(`return document.getElementById('hostile').textContent`), 5000);
  const guestEnd = await inPage(`return document.getElementById('end').textContent`);
  check('guest copy is the latest published version', guestEnd.includes('Rolled back at 15:40'), guestEnd);
  check(
    'scripts in the guest copy are boxed in',
    guestHostile && !guestHostile.includes('"overview":"status 200'),
    (guestHostile || '').slice(0, 160),
  );
  check(
    'a guest has the fusen mark alone, Comment, Comments and ⋯, and no Pages, Share or agent status',
    await shell(
      `const mark = q('.toolbar .pagename'); return mark?.tagName === 'SPAN' && mark.textContent.trim() === '' && !!mark.querySelector('svg') && !tool('Pages') && !!tool('Comment') && !!tool('Comments') && !!tool('More') && !tool('Share') && !q('.toolbar .status')`,
    ),
  );
  await pressKey('p');
  await sleep(200);
  check('P does nothing for a guest', await shell(`return !q('.pal')`));
  await waitFor(() => shell(`return qa('button.pin').length === 1`));
  await shell(`q('button.pin').click(); return 1`);
  check(
    'a guest sees the public answer but nothing private',
    await waitFor(() =>
      shell(
        `return qa('.pop .msg').length === 6 && !q('.pop .lane') && !q('.pop').textContent.includes('The p99 alert is noisy')`,
      ),
    ),
    await shell(`return q('.pop')?.textContent.slice(0, 200) ?? ''`),
  );
  check(
    'a new guest replying is asked for their name too',
    await shell(`return q('.pop .rbox input.name')?.compareDocumentPosition(q('.pop .rbox textarea')) === 4`),
  );
  await shell(`q('.pop .hb[aria-label=Close]').click(); return 1`);
  return ownerTab;
}

async function guestOpensOneTabTooMany({ tab, check, chrome, shots, home, link }) {
  const settings = path.join(home, 'settings.json');
  fs.writeFileSync(settings, JSON.stringify({ limits: { tabsPerGuest: 1 } }));
  const extra = driverFor(await connect(await chrome.newTab()), shots);
  await extra.start();
  await extra.cdp('Page.navigate', { url: link });
  const told = 'Too many tabs open on this page. Close one and try again.';
  const toast = () => extra.shell(`return q('.toast')?.textContent ?? ''`);
  check(
    'a guest with one tab too many is told to close one',
    await waitFor(() => extra.shell(`return q('.toast')?.textContent.includes(${JSON.stringify(told)}) ?? false`)),
    await toast(),
  );
  fs.rmSync(settings);
  // Close the tab itself, not just our connection to it, so the main tab is the only one left in front.
  await extra.cdp('Page.close');
  extra.close();
  await tab.cdp('Page.bringToFront');
  await waitFor(() => tab.shell(`return document.visibilityState === 'visible'`));
}

// When a tap opened nothing: how old the page frame is, then tap again and list the input events it sees.
async function lostTap({ shell, inPage, click }, at) {
  const before = await inPage(
    `return { age: Math.round(performance.now()), path: location.pathname + location.search }`,
  );
  await inPage(
    `window.__c = []; for (const type of ['pointerdown', 'mousedown', 'click']) document.addEventListener(type, (e) => window.__c.push(type + ' ' + e.clientX + ',' + e.clientY + ' ' + e.target.tagName), true); return 1`,
  );
  await click(at.x, at.y);
  await sleep(800);
  return {
    before,
    events: await inPage(`return window.__c ?? 'frame reloaded'`),
    seen: await inPage(`return [document.visibilityState, document.hasFocus(), innerWidth, innerHeight]`),
    shell: await shell(
      `return [document.visibilityState, document.hasFocus(), innerWidth, document.getElementById('fusen-page').getAttribute('src')]`,
    ),
    opened: await shell(`return !!q('.pop textarea, .sheet textarea')`),
  };
}

const guestState = async ({ shell, evalIn }) => ({
  pins: await shell(`return qa('button.pin').map((pin) => pin.textContent + '@' + pin.style.transform)`),
  toast: await shell(`return q('.toast')?.textContent ?? ''`),
  view: await shell(
    `const api = document.querySelector('script[data-fusen-api]').dataset.fusenApi; const view = await (await fetch(api)).json(); return view.threads.map((t) => ({ author: t.author, body: t.body.slice(0, 30), anchor: t.anchor }))`,
  ),
  heard: await evalIn(null, `return window.__heard.filter((line) => !/^(points|scroll) /.test(line)).slice(-12)`),
});

async function guestOnPhone({ tab, check, link }) {
  const { cdp, shell, inPage, navigate, click, pressKey } = tab;
  await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
  await navigate(link);
  await waitFor(() => shell(`return qa('button.pin').length >= 1`));
  await shell(`tool('Comment').click(); return 1`);
  await waitFor(async () => (await inPage(`return document.documentElement.dataset.fusenMode`)) === 'comment');
  const guestPhoneLead = await inPage(
    `const r = document.getElementById('title').getBoundingClientRect(); return { x: r.left + 30, y: r.top + 8 }`,
  );
  await click(guestPhoneLead.x, guestPhoneLead.y);
  const asked = await waitFor(() => shell(`return !!q('.sheet input.name')`));
  if (!asked) {
    console.log('PROBE2', JSON.stringify(await lostTap(tab, guestPhoneLead)));
    console.log(
      'PHONE DEBUG',
      JSON.stringify({
        at: guestPhoneLead,
        under: await shell(
          `const el = document.elementFromPoint(${guestPhoneLead.x}, ${guestPhoneLead.y}); return el ? el.tagName + '.' + el.className : null`,
        ),
        mode: await inPage(`return document.documentElement.dataset.fusenMode ?? 'none'`),
        sheet: await shell(`return q('.sheet')?.outerHTML.slice(0, 300) ?? null`),
        ...(await guestState(tab)),
      }),
    );
  }
  check('phone: a new guest is asked for their name on the sheet', asked);
  await pressKey('Escape');
  await pressKey('Escape');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 2, mobile: false });
}

async function guestComments({ tab, check, api, pageId, link }) {
  const { cdp, logs, evalIn, shell, inPage, navigate, click } = tab;
  await navigate(link);
  await shell(`tool('Comment').click(); return 1`);
  await waitFor(async () => (await inPage(`return document.documentElement.dataset.fusenMode`)) === 'comment');
  const lead2 = await inPage(
    `const r = document.getElementById('lead').getBoundingClientRect(); return { x: r.left + 40, y: r.top + 8 }`,
  );
  await click(lead2.x, lead2.y);
  const guestComposer = await waitFor(() => shell(`return !!q('.pop textarea')`));
  if (!guestComposer) {
    console.log(
      'GUEST DEBUG',
      JSON.stringify(await lostTap(tab, lead2)),
      JSON.stringify(
        {
          mode: await inPage(`return document.documentElement.dataset.fusenMode ?? 'none'`),
          heard: await evalIn(null, 'return window.__heard.slice(-8)'),
          logs: logs.slice(-8),
        },
        null,
        1,
      ),
    );
  }
  check('a new guest is asked for their name with the first comment', await shell(`return !!q('.pop input.name')`));
  check(
    'a guest cannot ask the agent: one Comment button, and it says who sees it',
    await shell(
      `return !q('.pop .caret') && sendBtn().textContent.trim() === 'Comment' && q('.pop .ract .hint')?.textContent === 'Everyone on the link sees it.'`,
    ),
  );
  await shell(`q('.pop input.name').focus(); return 1`);
  await cdp('Input.insertText', { text: 'Ana' });
  await shell(`q('.pop textarea').focus(); return 1`);
  await cdp('Input.insertText', { text: 'From a guest' });
  await shell(`sendBtn().click(); return 1`);
  const posted = await waitFor(() => shell(`return qa('button.pin').length === 2`));
  if (!posted) {
    console.log('GUEST POST DEBUG', JSON.stringify(await guestState(tab), null, 1));
  }
  check('guest can comment through the shell', posted);
  await shell(
    `qa('button.pin').sort((a, b) => parseInt(b.textContent) - parseInt(a.textContent))[0].click(); return 1`,
  );
  check(
    "a guest's own thread offers Delete on its message, and no Resolve",
    await waitFor(() => shell(`return !!q('.pop .msg .mdel') && !q('.pop .hb[aria-label=Resolve]')`)),
  );
  await shell(`q('.pop .hb[aria-label=Close]').click(); return 1`);
  const view = await api(`/api/pages/${pageId}`);
  check(
    'the guest comment reached the owner as a plain comment, with the name',
    view.threads.some(
      (t) => t.author === 'guest' && t.body === 'From a guest' && t.guestName === 'Ana' && t.status === 'posted',
    ),
  );
}

async function deletions({ tab, check, pageId, menuRows, openMenu, ownerTab, fusen, api, say, handOver }) {
  const { shot, pressKey } = tab;
  const deleted = await guestDeletes({ check, guest: tab, fusen, api, pageId });
  await openMenu();
  const guestRows = await menuRows();
  check('the ⋯ menu shows the chosen name', guestRows.includes('Name: Ana'), guestRows.join(' | '));
  await pressKey('Escape');
  await shot('06-desktop-guest');
  const ownerSees = await waitFor(async () => {
    const people = await peopleRows(ownerTab);
    return people.join(' | ') === 'Y You Here now | A Ana On the wifi link' && people;
  });
  check(
    "once named, the owner's list shows the guest by name and link",
    ownerSees,
    JSON.stringify(await peopleRows(ownerTab)),
  );
  check(
    'naming yourself is not announced as someone new',
    !(await ownerTab.shell(`return q('.toast')?.textContent.includes('opened the page') ?? false`)),
  );
  await ownerTab.shot('06-desktop-owner-sees-guest');
  await ownerDeletes({
    check,
    owner: ownerTab,
    guest: tab,
    fusen,
    api,
    pageId,
    say,
    handOver,
    thread: deleted.thread,
    mine: deleted.mine,
    focus: () => ownerTab.cdp('Page.bringToFront'),
  });
}

async function guestSeesRestyle({ tab, check, project, page, ownerTab }) {
  const { cdp, inPage } = tab;
  const restyled = page('v2')
    .replace('The end.', 'The end. Rolled back at 15:40.')
    .replace('.tall{', 'h1{color:green} .tall{');
  fs.writeFileSync(path.join(project, 'report.html'), restyled);
  check(
    'the owner sees the style-only edit as not published, with the guest still here',
    await waitFor(() => ownerTab.shell(`return !!unpublishedPill()?.querySelector('.btn.ink')`), 9000),
    await ownerTab.shell(`return qa('.pill').map((pill) => pill.textContent).join(' | ')`),
  );
  await ownerTab.shell(`unpublishedPill().querySelector('.btn.ink').click(); return 1`);
  await cdp('Page.bringToFront');
  const guestMarks = () =>
    inPage(`return [...document.querySelectorAll('[data-fusen-changed]')].map((e) => e.tagName).join()`);
  check(
    'the guest gets the restyled version, with the heading marked as changed, and only it',
    await waitFor(async () => (await guestMarks()) === 'H1', 12_000),
    await guestMarks(),
  );
  check(
    'the guest copy really is the green one',
    (await inPage(`return getComputedStyle(document.querySelector('h1')).color`)) === 'rgb(0, 128, 0)',
  );
  await cdp('Page.navigate', { url: 'about:blank' });
  check(
    "when the guest leaves, their face goes from the owner's bar",
    await waitFor(async () => (await facesAndInitials(ownerTab)) === '', 8000),
    await facesAndInitials(ownerTab),
  );
  ownerTab.close();
}

export async function sharing(world) {
  const { shell, shot } = world.tab;
  const footer = () =>
    shell(`return { version: q('.sf .ver b')?.textContent, note: q('.sf .ver small')?.textContent }`);
  const wifiSwitch = `q('button.switch[aria-label="Same wifi"]')`;
  const confirmText = () => shell(`return q('.panel.sharep .confirm')?.textContent ?? ''`);
  const place = { ...world, footer, wifiSwitch, confirmText };
  await sharePanel(place);
  const hasWifi = Boolean(await shell(`return ${wifiSwitch}?.disabled === false`));
  let link = '';
  if (hasWifi) {
    await publishOnWifi(place);
    await editAfterPublishing(place);
    link = await turnOffAndOn(place);
  } else {
    console.log('SKIP sharing on wifi and the guest part: no wifi address on this machine');
  }
  await shot('05-desktop-shared');
  await shell(`q('.panel.sharep .hb[aria-label=Close]')?.click(); return 1`);

  await leakyPage({ ...place, hasWifi });
  if (!link) {
    return;
  }
  const guest = { ...place, link };
  const ownerTab = await guestOpensLink(guest);
  await guestOpensOneTabTooMany(guest);
  await guestOnPhone(guest);
  await guestComments(guest);
  await deletions({ ...guest, ownerTab });
  await guestSeesRestyle({ ...guest, ownerTab });
}
