import { phoneConfirmsOnThread, phoneDeletesOwn } from './e2e-delete.mjs';
import { roomUnder } from '../web/overlay/geometry.js';
import { sleep, waitFor } from './e2e-lib.mjs';

async function narrowLaptop({ tab, check, shellURL }) {
  const { cdp, shell, inPage, shot, navigate, click } = tab;
  await cdp('Emulation.setDeviceMetricsOverride', { width: 760, height: 800, deviceScaleFactor: 2, mobile: false });
  await navigate(shellURL);
  const narrow = await shell(
    `return { width: innerWidth, bar: Math.round(q('.toolbar').getBoundingClientRect().right), rights: qa('.toolbar button').map((b) => Math.round(b.getBoundingClientRect().right)) }`,
  );
  check(
    'a 760px laptop: every toolbar button stays inside the window',
    narrow.bar <= narrow.width && Math.max(...narrow.rights) <= narrow.width,
    JSON.stringify(narrow),
  );
  await shot('07-narrow-laptop');
  await shell(`tool('Comment').click(); return 1`);
  await waitFor(async () => (await inPage(`return document.documentElement.dataset.fusenMode`)) === 'comment');
  const inWindow = async (x, y) => {
    await click(x, y);
    await waitFor(() => shell(`return !!q('.pop textarea')`));
    const box = await shell(
      `const r = q('.pop').getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom), width: innerWidth, height: innerHeight }`,
    );
    await shell(`btn('Cancel').click(); return 1`);
    await waitFor(async () => !(await shell(`return !!q('.pop')`)));
    return box;
  };
  const atRight = await inWindow(720, 300);
  check(
    'a comment box near the right edge stays inside a 760px window',
    atRight.left >= 0 && atRight.right <= atRight.width,
    JSON.stringify(atRight),
  );
  const atBottom = await inWindow(300, 650);
  check(
    'a comment box near the bottom stays inside the window',
    atBottom.top >= 0 && atBottom.bottom <= atBottom.height,
    JSON.stringify(atBottom),
  );
  await shell(`q('.toolbar .tool.on')?.click(); return 1`);

  await cdp('Emulation.setDeviceMetricsOverride', { width: 680, height: 640, deviceScaleFactor: 2, mobile: false });
  await navigate(shellURL);
  await waitFor(() => shell(`return qa('button.pin').length >= 1`));
  const aboveBar = () =>
    waitFor(async () => {
      const at = await shell(
        `return { bar: q('.toolbar').getBoundingClientRect().toJSON(), pop: q('.pop')?.getBoundingClientRect().toJSON() }`,
      );
      return at.pop && at.pop.bottom <= at.bar.top + 0.5 && at.pop.top >= 0;
    });
  await shell(`tool('Comment').click(); return 1`);
  await waitFor(async () => (await inPage(`return document.documentElement.dataset.fusenMode`)) === 'comment');
  await click(200, 500);
  await waitFor(() => shell(`return !!q('.pop textarea')`));
  check('a narrow window: the comment box ends above the toolbar', await aboveBar());
  await shell(`q('.pop textarea').focus(); return 1`);
  await cdp('Input.insertText', { text: 'A note low on the page' });
  await shell(`sendBtn().click(); return 1`);
  await waitFor(() => shell(`return !q('.pop')`));
  await shell(
    `qa('button.pin').sort((a, b) => parseInt(b.textContent) - parseInt(a.textContent))[0].click(); return 1`,
  );
  check('a narrow window: the open thread ends above the toolbar', await aboveBar());
  await shell(`q('.pop .hb[aria-label=Close]').click(); return 1`);
}

async function belowTheFold({ tab, check, shellURL }) {
  const { cdp, shell, inPage, navigate, click, pressKey } = tab;
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 2, mobile: false });
  await navigate(shellURL);
  await waitFor(() => shell(`return qa('button.pin').length >= 2`));
  await inPage(`scrollTo(0, 900); return 1`);
  await waitFor(async () => (await inPage(`return scrollY`)) > 800);
  await shell(`tool('Comment').click(); return 1`);
  await waitFor(async () => (await inPage(`return document.documentElement.dataset.fusenMode`)) === 'comment');
  await click(600, 300);
  await waitFor(() => shell(`return !!q('.pop textarea')`));
  await shell(`q('.pop textarea').focus(); return 1`);
  await cdp('Input.insertText', { text: 'Far below the fold' });
  await shell(`sendBtn().click(); return 1`);
  await waitFor(() => shell(`return !q('.pop')`));
  await shell(`q('.toolbar .tool.on')?.click(); return 1`);
  await inPage(`scrollTo(0, 0); return 1`);
  await waitFor(async () => (await inPage(`return scrollY`)) === 0);
  const pinTops = () =>
    shell(
      `return qa('button.pin').map((pin) => ({ n: parseInt(pin.textContent), top: Math.round(pin.getBoundingClientRect().top) })).sort((a, b) => a.n - b.n)`,
    );
  await waitFor(async () => {
    const [top] = await pinTops();
    return top.top > 0;
  });
  const pinsBefore = await pinTops();
  const lowest = pinsBefore.at(-1);
  check('a pin sits below the fold', lowest.top > 800, JSON.stringify(pinsBefore));
  await shell(
    `const pins = qa('button.pin'); pins[pins.findIndex((pin) => parseInt(pin.textContent) === ${lowest.n}) - 1].focus(); return 1`,
  );
  await pressKey('Tab');
  check(
    'Tab to a pin below the fold scrolls the page, and the pin comes into view above the toolbar',
    await waitFor(async () => {
      const top = await shell(
        `const pin = q('button.pin:focus'); return pin ? { top: pin.getBoundingClientRect().bottom, bar: q('.toolbar').getBoundingClientRect().top } : null`,
      );
      return top && top.top > 0 && top.top < top.bar && (await inPage(`return scrollY`)) > 0;
    }, 4000),
  );
  check('the pin layer itself never scrolls', (await shell(`return q('.pins').scrollTop`)) === 0);
  const anchored = await waitFor(async () => {
    const scrolled = await inPage(`return scrollY`);
    const [top] = await pinTops();
    return Math.abs(pinsBefore[0].top - scrolled - top.top) <= 1;
  }, 4000);
  check('another pin still sits on its anchor', anchored);
  await inPage(`scrollTo(0, document.documentElement.scrollHeight); return 1`);
  await waitFor(async () => (await shell(`return qa('button.pin')[0].getBoundingClientRect().top`)) < 0);
  await shell(`qa('button.pin')[1].focus(); return 1`);
  await cdp('Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    key: 'Tab',
    code: 'Tab',
    windowsVirtualKeyCode: 9,
    modifiers: 8,
  });
  await cdp('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Tab',
    code: 'Tab',
    windowsVirtualKeyCode: 9,
    modifiers: 8,
  });
  check(
    'Shift+Tab onto a pin above the screen scrolls the page up to it',
    await waitFor(async () => {
      const at = await shell(`const pin = q('button.pin:focus'); return pin ? pin.getBoundingClientRect().top : -1`);
      return at > 0 && at < 740;
    }, 4000),
  );
  await inPage(`scrollTo(0, 0); return 1`);
  const lowestTop = () =>
    shell(
      `return Math.round(qa('button.pin').find((pin) => parseInt(pin.textContent) === ${lowest.n}).getBoundingClientRect().top)`,
    );
  await waitFor(async () => (await lowestTop()) === lowest.top);
  const wanted = (await shell(`return q('.toolbar').getBoundingClientRect().top`)) - 40;
  await inPage(`scrollTo(0, ${lowest.top - wanted}); return 1`);
  const settled = await waitFor(async () => Math.abs((await lowestTop()) - wanted) <= 2, 4000);
  const lowRect = await shell(
    `const pin = qa('button.pin').find((one) => parseInt(one.textContent) === ${lowest.n}); const r = pin.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }`,
  );
  const scrollBefore = await inPage(`return scrollY`);
  await click(lowRect.x, lowRect.y);
  await sleep(1200);
  check(
    'clicking a pin close to the toolbar does not scroll the page',
    settled && (await shell(`return !!q('.pop')`)) && (await inPage(`return scrollY`)) === scrollBefore,
    `${scrollBefore} -> ${await inPage(`return scrollY`)}`,
  );
  await shell(`q('.pop .hb[aria-label=Close]').click(); return 1`);
  await inPage(`scrollTo(0, 0); return 1`);
}

async function phoneToolbar({ tab, check, shellURL }) {
  const { cdp, shell, inPage, shot, navigate } = tab;
  await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
  await navigate(shellURL);
  await waitFor(() => shell(`return qa('button.pin').length >= 2`));
  const phone = await shell(
    `const t = q('.toolbar').getBoundingClientRect(); return { right: Math.round(t.right), width: innerWidth, pins: qa('button.pin').length, status: !!q('.toolbar .status') }`,
  );
  check(
    'phone: the toolbar fits with its status, and pins show',
    phone.right <= phone.width && phone.pins >= 2 && phone.status,
    JSON.stringify(phone),
  );
  await shot('08-phone');
  const end = await waitFor(() =>
    inPage(
      `const body = document.body; const below = document.documentElement.scrollHeight - (body.getBoundingClientRect().bottom + scrollY); return { extra: Math.round(below - parseFloat(getComputedStyle(body).marginBottom)) }`,
    ),
  );
  const toolbar = await shell(`return q('.toolbar').getBoundingClientRect().height`);
  check(
    'phone: the page gets room after its end for the toolbar, as much as the toolbar needs',
    end?.extra === roomUnder({ height: toolbar }),
    `${end?.extra}px after the page's own end, toolbar ${toolbar}px`,
  );
  await inPage(`scrollTo(0, 0); return 1`);
}

async function phoneSheet({ tab, check, sheetState, sheetField, sheetOpen, openPinNumber, typeInSheet }) {
  const { shell, shot, pressKey } = tab;
  await openPinNumber(1);
  check(
    'phone: a pin opens the thread in a sheet above the toolbar',
    (await sheetOpen()) &&
      (await shell(`return q('.sheet').getBoundingClientRect().bottom <= q('.toolbar').getBoundingClientRect().top`)),
  );
  await shot('09-phone-thread');
  const openSheet = await sheetState();
  check(
    'phone: the handle says the sheet is open',
    openSheet.expanded === 'true' && openSheet.field,
    JSON.stringify(openSheet),
  );
  await shell(`q('.grab').click(); return 1`);
  const folded = await waitFor(() => sheetField('folded'));
  const foldedState = await sheetState();
  check(
    'phone: the handle folds the thread to its latest message',
    folded && foldedState.expanded === 'false' && !foldedState.field && /\S+\s+\S/.test(foldedState.line),
    JSON.stringify(foldedState),
  );
  await shot('10-phone-folded');
  await shell(`q('.folded-line').click(); return 1`);
  check('phone: tapping the line unfolds it', await waitFor(async () => !(await sheetField('folded'))));
  check('phone: the sheet has no resize corner', !(await shell(`return !!q('.corner')`)));
  const before = await sheetField('msgs');
  await typeInSheet('Phone reply by Enter');
  await pressKey('Enter');
  check(
    'phone: Enter sends a reply',
    await waitFor(async () => (await sheetField('msgs')) === before + 1),
    JSON.stringify(await sheetState()),
  );
  await typeInSheet('Phone reply by the button '.repeat(8));
  await shell(`sendBtn().click(); return 1`);
  check('phone: the send button sends a reply', await waitFor(async () => (await sheetField('msgs')) === before + 2));
  check(
    'phone: the box is empty and the button off after sending',
    await shell(`return q('.sheet textarea').value === '' && sendBtn().disabled`),
  );
}

async function phone360({ tab, check, shellURL, sheetField, sheetOpen, openPinNumber }) {
  const { cdp, shell, shot, navigate, pressKey } = tab;
  await cdp('Emulation.setDeviceMetricsOverride', { width: 360, height: 740, deviceScaleFactor: 3, mobile: true });
  await navigate(shellURL);
  await waitFor(() => shell(`return qa('button.pin').length >= 1`));
  await openPinNumber(1);
  await sheetOpen();
  await shell(`q('.grab').click(); return 1`);
  await waitFor(() => sheetField('folded'));
  const narrowLine = await shell(
    `const line = q('.folded-line'); const sheet = q('.sheet').getBoundingClientRect(); return { cut: line.scrollWidth > line.clientWidth, ellipsis: getComputedStyle(line).textOverflow, right: Math.round(sheet.right), width: innerWidth }`,
  );
  check(
    'phone 360: a long latest message is ellipsised, not overflowing',
    narrowLine.cut && narrowLine.ellipsis === 'ellipsis' && narrowLine.right <= narrowLine.width,
    JSON.stringify(narrowLine),
  );
  await shot('11-phone-360-folded');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
  await navigate(shellURL);
  await waitFor(() => shell(`return qa('button.pin').length >= 1`));
  await openPinNumber(1);
  await sheetOpen();
  await pressKey('Escape');
  check('phone: Escape closes the sheet', await waitFor(async () => !(await sheetField('sheet'))));
}

const scrollSettled = (inPage) =>
  waitFor(async () => {
    const before = await inPage(`return scrollY`);
    await sleep(300);
    return before === (await inPage(`return scrollY`));
  });

async function phoneComments({ tab, check, sheetState, sheetField, sheetOpen, openPinNumber, typeInSheet }) {
  const { shell, inPage, click, pressKey } = tab;
  await scrollSettled(inPage);
  await inPage(`scrollTo(0, 0); return 1`);
  await waitFor(async () => (await inPage(`return scrollY`)) === 0);
  await shell(`tool('Comment').click(); return 1`);
  check(
    'phone: the Comment tool turns comment mode on',
    await waitFor(async () => (await inPage(`return document.documentElement.dataset.fusenMode`)) === 'comment'),
  );
  const phoneLead = await inPage(
    `const r = document.getElementById('title').getBoundingClientRect(); return { x: r.left + 30, y: r.top + 8 }`,
  );
  await click(phoneLead.x, phoneLead.y);
  check(
    'phone: a new comment opens the sheet with a title',
    (await sheetOpen()) && (await sheetField('title')) === 'New comment',
    JSON.stringify(await sheetState()),
  );
  const pinsBefore = await shell(`return qa('button.pin').length`);
  await typeInSheet('Posted from the sheet');
  await pressKey('Enter');
  check('phone: posting a comment closes the sheet', await waitFor(async () => !(await sheetField('sheet'))));
  const pinCount = pinsBefore + 1;
  await waitFor(() => shell(`return qa('button.pin').length === ${pinCount}`));
  const newest = await shell(`return Math.max(...qa('button.pin').map((pin) => parseInt(pin.textContent)))`);
  await openPinNumber(newest);
  await sheetOpen();
  check(
    'phone: a thread has no Delete in its header, and none on a message until it is tapped',
    (await sheetOpen()) &&
      (await shell(`return !q('.sheet .hb[aria-label=Delete]') && !q('.sheet .mdel') && !q('.sheet .rowact')`)),
    JSON.stringify(await sheetState()),
  );
  await phoneDeletesOwn({ check, tab, pins: pinCount });
  await openPinNumber(1);
  await sheetOpen();
  await phoneConfirmsOnThread({ check, tab });
  check('phone: a thread offers Resolve on the sheet', await sheetField('resolve'), JSON.stringify(await sheetState()));
  await shell(`q('.sheet .hb[aria-label=Resolve]').click(); return 1`);
  check('phone: Resolve closes the sheet', await waitFor(async () => !(await sheetField('sheet'))));
}

export async function narrowAndPhone(world) {
  const { shell, cdp } = world.tab;
  const SHEET_STATE = `const s = q('.sheet'); return { sheet: !!s, folded: !!q('.sheet.folded'), expanded: q('.grab')?.getAttribute('aria-expanded'), line: q('.folded-line')?.textContent ?? '', field: !!q('.sheet textarea'), msgs: qa('.sheet .msg').length, resolve: !!q('.sheet .hb[aria-label=Resolve]'), remove: !!q('.sheet .hb[aria-label=Delete]'), title: q('.sheet .thead b')?.textContent ?? '' }`;
  const sheetState = () => shell(SHEET_STATE);
  const sheetField = (key) => shell(`${SHEET_STATE}[${JSON.stringify(key)}]`);
  const sheetOpen = () => waitFor(() => sheetField('sheet'), 4000);
  const openPinNumber = (number) =>
    shell(`qa('button.pin').find((pin) => parseInt(pin.textContent) === ${number}).click(); return 1`);
  const typeInSheet = async (text) => {
    await shell(`q('.sheet textarea').focus(); return 1`);
    await cdp('Input.insertText', { text });
  };
  const sheet = { ...world, sheetState, sheetField, sheetOpen, openPinNumber, typeInSheet };
  await narrowLaptop(world);
  await belowTheFold(world);
  await phoneToolbar(world);
  await phoneSheet(sheet);
  await phone360(sheet);
  await phoneComments(sheet);
}
