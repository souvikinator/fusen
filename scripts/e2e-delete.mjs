import { waitFor } from './e2e-lib.mjs';

const NEWEST_PIN = `qa('button.pin').sort((a, b) => parseInt(b.textContent) - parseInt(a.textContent))[0]`;
const PIN = (number) => `q('button.pin[aria-label="Comment ${number}"]')`;
export const ROWS = `qa('.pop .msg')`;
export const TRASH = (row) => `${ROWS}[${row}].querySelector('.mdel')`;
export const BODIES = `${ROWS}.map((row) => row.querySelector('.body').textContent)`;
const CONFIRM = `q('.pop .rowconfirm')`;
const CLOSE = `q('.pop .hb[aria-label=Close]').click(); return 1`;
const SLOW_MS = 700;
const isSame = (a, b) => Math.abs(a - b) < 0.6;

const edges = (driver, expr) =>
  driver.shell(`const box = (${expr}).getBoundingClientRect(); return [box.left, box.right, box.top, box.bottom]`);

// The sheet may still be scrolling the picked message into view: read every box at once, after two reads agree.
async function stillEdges(driver, exprs) {
  const read = () =>
    driver.shell(
      `return [${exprs.join(', ')}].map((el) => { const box = el.getBoundingClientRect(); return [box.left, box.right, box.top, box.bottom]; })`,
    );
  let last = await read();
  await waitFor(async () => {
    const now = await read();
    const isStill = JSON.stringify(now) === JSON.stringify(last);
    last = now;
    return isStill;
  });
  return last;
}

const confirmState = (driver) =>
  driver.shell(
    `const box = ${CONFIRM}; return box && { text: box.querySelector('span').textContent, yes: box.querySelector('.btn.danger').textContent, focus: R.activeElement?.textContent ?? '', doomed: ${ROWS}.filter((row) => row.classList.contains('doomed')).length, count: qa('.pop .rowconfirm').length }`,
  );

const openedConfirm = (driver) =>
  waitFor(async () => {
    const state = await confirmState(driver);
    return state?.focus === 'Cancel' && state;
  });

const refusedWith = (driver, id) =>
  driver.shell(
    `const api = document.querySelector('script[data-fusen-page]').dataset.fusenApi; const response = await fetch(api + '/comments/' + ${JSON.stringify(id)}, { method: 'DELETE', headers: { 'x-fusen': '1' } }); return response.status`,
  );

export async function guestDeletes({ check, guest, fusen, api, pageId }) {
  const { shell, cdp, shot } = guest;
  let view = await api(`/api/pages/${pageId}`);
  const ana = view.threads.find((thread) => thread.body === 'From a guest');
  const owners = view.threads.flatMap((thread) => thread.replies).find((reply) => reply.private);
  fusen('reply', ana.id, 'Noted, thanks Ana');
  await shell(`${NEWEST_PIN}.click(); return 1`);
  for (const [count, text] of [
    [3, 'Ana again'],
    [4, 'Ana once more'],
  ]) {
    await waitFor(() => shell(`return ${ROWS}.length === ${count - 1}`));
    await shell(`q('.pop textarea').focus(); return 1`);
    await cdp('Input.insertText', { text });
    await shell(`sendBtn().click(); return 1`);
    await waitFor(() => shell(`return ${ROWS}.length === ${count}`));
  }
  check(
    'a guest sees a trash button only on their own messages',
    (await waitFor(() =>
      shell(`return ${ROWS}.map((row) => !!row.querySelector('.mdel')).join() === 'true,false,true,true'`),
    )) &&
      (await shell(
        `return qa('.pop .mdel').every((button) => button.getAttribute('aria-label') === 'Delete message')`,
      )),
    await shell(`return ${ROWS}.map((row) => !!row.querySelector('.mdel')).join()`),
  );

  view = await api(`/api/pages/${pageId}`);
  const noted = view.threads
    .find((thread) => thread.id === ana.id)
    .replies.find((reply) => reply.body === 'Noted, thanks Ana');
  const [others, hidden] = [await refusedWith(guest, noted.id), await refusedWith(guest, owners.id)];
  check('a guest’s direct DELETE of someone else’s comment is refused with 403', others === 403, String(others));
  check('a guest’s direct DELETE of the owner’s private comment is a 404', hidden === 404, String(hidden));
  view = await api(`/api/pages/${pageId}`);
  check(
    'neither refused delete took anything away',
    view.threads.find((thread) => thread.id === ana.id).replies.some((reply) => reply.id === noted.id) &&
      view.threads.flatMap((thread) => thread.replies).some((reply) => reply.id === owners.id),
  );

  await shell(`${TRASH(0)}.click(); return 1`);
  const asked = await openedConfirm(guest);
  check(
    'a guest’s first message that others replied to says it will show as “Message deleted”',
    asked?.text === 'Others replied, so it shows as “Message deleted”.' &&
      asked.yes === 'Delete' &&
      asked.doomed === 1 &&
      asked.focus === 'Cancel',
    JSON.stringify(asked),
  );
  await shot('13-guest-delete-confirm');
  await shell(`q('.pop .rowconfirm .btn.danger').click(); return 1`);
  check(
    'deleting it leaves the author and time with “Message deleted”, and no trash for them',
    await waitFor(() =>
      shell(
        `const row = ${ROWS}[0]; return row.classList.contains('gone') && row.querySelector('.body').textContent === 'Message deleted' && !row.querySelector('.mdel') && !!row.querySelector('.who .meta') && ${ROWS}.length === 4 && !${CONFIRM}`,
      ),
    ),
    await shell(`return ${BODIES}.join(' | ')`),
  );
  view = await api(`/api/pages/${pageId}`);
  const kept = view.threads.find((thread) => thread.id === ana.id);
  check(
    'the owner’s side keeps it as an empty, withdrawn message',
    kept.withdrawn === true && kept.body === '',
    JSON.stringify(kept.body),
  );
  await shot('14-guest-placeholder');
  await shell(CLOSE);
  return { thread: kept, mine: kept.replies.filter((reply) => reply.body.startsWith('Ana ')) };
}

const lookTheme = (driver, theme) => driver.shell(`q('.ui').dataset.theme = '${theme}'; return 1`);

async function singleAndBusy({ check, owner }) {
  const { shell } = owner;
  await shell(
    `window.__deletes = 0; window.__fetch = window.fetch; window.fetch = (url, init) => { if (init?.method !== 'DELETE') { return window.__fetch(url, init); } window.__deletes += 1; return new Promise((later) => setTimeout(later, ${SLOW_MS})).then(() => window.__fetch(url, init)); }; return 1`,
  );
  const before = await shell(`return ${ROWS}.length`);
  await shell(`${TRASH(2)}.click(); return 1`);
  await waitFor(() => confirmState(owner));
  await shell(`const yes = q('.pop .rowconfirm .btn.danger'); yes.click(); yes.click(); return 1`);
  const busy = await shell(
    `const [no, yes] = qa('.pop .rowconfirm .btn'); return { yes: yes.textContent, disabled: yes.disabled && no.disabled }`,
  );
  check(
    'while deleting, the button says Deleting… and both are off',
    busy.yes === 'Deleting…' && busy.disabled,
    JSON.stringify(busy),
  );
  check(
    'deleting one reply keeps the popover open, without it',
    await waitFor(() => shell(`return !!q('.pop') && !${CONFIRM} && ${ROWS}.length === ${before - 1}`)),
    await shell(`return ${BODIES}.join(' | ')`),
  );
  check(
    'a double click sends one request',
    (await shell(`return window.__deletes`)) === 1,
    await shell(`return String(window.__deletes)`),
  );

  await shell(
    `window.fetch = (url, init) => init?.method === 'DELETE' ? Promise.resolve(new Response(JSON.stringify({ error: 'The server said no.' }), { status: 500 })) : window.__fetch(url, init); return 1`,
  );
  await shell(`${TRASH(2)}.click(); return 1`);
  await waitFor(() => confirmState(owner));
  await shell(`q('.pop .rowconfirm .btn.danger').click(); return 1`);
  check(
    'when the server refuses, a toast says why and the confirm stays',
    await waitFor(() =>
      shell(
        `return /The server said no\\./.test(q('.toast')?.textContent ?? '') && !!${CONFIRM} && !q('.pop .rowconfirm .btn.danger').disabled && q('.pop .rowconfirm .btn.danger').textContent === 'Delete'`,
      ),
    ),
    await shell(`return q('.toast')?.textContent ?? ''`),
  );
  await shell(`window.fetch = window.__fetch; return 1`);
}

async function askedWhileWorking({ check, owner, handOver }) {
  const { shell, pressKey } = owner;
  const delivered = await handOver();
  check(
    'the agent takes the owner’s question',
    delivered.code === 2 && delivered.text.includes('Which commit broke it?'),
    `exit ${delivered.code}`,
  );
  await waitFor(() => shell(`return ${ROWS}.length === 5`));
  await shell(`${TRASH(4)}.click(); return 1`);
  const waiting = await openedConfirm(owner);
  check(
    'an ask the agent is working on warns that its answer will be dropped, and focus is on Cancel',
    waiting?.text === 'Delete this message? The agent is working on this. Its answer will be dropped.' &&
      waiting.yes === 'Delete' &&
      waiting.focus === 'Cancel',
    JSON.stringify(waiting),
  );
  await pressKey('Escape');
  check(
    'Escape closes only the confirm, and the popover stays',
    await waitFor(() => shell(`return !${CONFIRM} && !!q('.pop') && !q('.msg.doomed')`)),
  );
}

async function questionAndAnswer({ check, owner, fusen, ask }) {
  const { shell, shot } = owner;
  fusen('reply', ask.id, 'Commit 4f2a broke it.');
  await waitFor(() => shell(`return ${ROWS}.length === 6`));
  await shell(`${TRASH(4)}.click(); return 1`);
  const pair = await openedConfirm(owner);
  check(
    'a question and its answer: both are marked, and the confirm says so',
    pair?.text === 'This deletes the question and the agent’s answer.' &&
      pair.yes === 'Delete both' &&
      pair.doomed === 2,
    JSON.stringify(pair),
  );
  const [rowAt, confirmAt, textAt, bodyAt] = await stillEdges(owner, [
    `${ROWS}[5]`,
    CONFIRM,
    `${CONFIRM}.querySelector('span')`,
    `${ROWS}[5].querySelector('.body')`,
  ]);
  check(
    'the confirm sits right under the last marked row, on the same edges, its text on the message column',
    isSame(rowAt[0], confirmAt[0]) &&
      isSame(rowAt[1], confirmAt[1]) &&
      isSame(rowAt[3], confirmAt[2]) &&
      isSame(textAt[0], bodyAt[0]),
    JSON.stringify({ rowAt, confirmAt, textAt, bodyAt }),
  );
  const tints = await shell(
    `const tint = (el) => getComputedStyle(el).backgroundColor; return [tint(${ROWS}[4]), tint(${ROWS}[5]), tint(${CONFIRM})]`,
  );
  check(
    'the marked rows and the confirm are one red',
    tints[0] === tints[1] && tints[1] === tints[2] && tints[0] !== 'rgba(0, 0, 0, 0)',
    tints.join(' / '),
  );
  await shot('15-owner-delete-pair');
  await lookTheme(owner, 'dark');
  await shot('15-owner-delete-pair-dark');
  await lookTheme(owner, 'light');
}

async function oneConfirmAtATime({ check, owner }) {
  const { shell } = owner;
  await shell(`${TRASH(2)}.click(); return 1`);
  const moved = await openedConfirm(owner);
  check(
    'clicking another trash moves the one confirm',
    moved?.text === 'Delete this message?' && moved.count === 1 && moved.doomed === 1,
    JSON.stringify(moved),
  );
  await shell(`q('.pop .rowconfirm .btn.ghost').click(); return 1`);
  check('Cancel closes it', await waitFor(() => shell(`return !${CONFIRM} && !q('.msg.doomed')`)));
}

async function goneUnderneath({ check, owner, guest, mine }) {
  await owner.shell(`${TRASH(2)}.click(); return 1`);
  await waitFor(() => confirmState(owner));
  const before = await owner.shell(`return ${ROWS}.length`);
  await guest.shell(
    `const api = document.querySelector('script[data-fusen-page]').dataset.fusenApi; const response = await fetch(api + '/comments/' + ${JSON.stringify(mine.id)}, { method: 'DELETE', headers: { 'x-fusen': '1' } }); return response.status`,
  );
  check(
    'when the message goes under an open confirm, the confirm closes by itself',
    await waitFor(() => owner.shell(`return !${CONFIRM} && ${ROWS}.length === ${before - 1} && !!q('.pop')`)),
    await owner.shell(`return ${BODIES}.join(' | ')`),
  );
}

async function wholeThread({ check, owner, say, anchor }) {
  const { shell } = owner;
  await shell(CLOSE);
  const before = await shell(`return qa('button.pin').length`);
  const spare = await say({ body: 'A thread to delete', anchor });
  const pins = before + 1;
  await waitFor(() => shell(`return qa('button.pin').length === ${pins}`));
  const number = await waitFor(() =>
    shell(`return qa('button.pin').map((pin) => parseInt(pin.textContent)).sort((a, b) => b - a)[0]`),
  );
  await shell(`${PIN(number)}.click(); return 1`);
  await waitFor(() => shell(`return ${ROWS}.length === 1`));
  await shell(`${TRASH(0)}.click(); return 1`);
  const asked = await waitFor(() => confirmState(owner));
  check(
    'the first message’s trash deletes the thread, and says so',
    asked?.text === 'This deletes the whole thread.' && asked.yes === 'Delete thread',
    JSON.stringify(asked),
  );
  await shell(`q('.pop .rowconfirm .btn.danger').click(); return 1`);
  check(
    'deleting the first message closes the popover, drops the pin and says Thread deleted',
    await waitFor(() =>
      shell(
        `return !q('.pop') && qa('button.pin').length === ${pins - 1} && /Thread deleted/.test(q('.toast')?.textContent ?? '')`,
      ),
    ),
    await shell(`return q('.toast')?.textContent ?? ''`),
  );
  return spare;
}

async function laneRhythm({ check, owner, fusen, say, thread, number }) {
  const { shell, shot } = owner;
  const secret = await say({ body: 'Is it only this page?', parentId: thread.id, ask: true, private: true });
  fusen('reply', secret.id, 'Only this one.');
  await shell(`${PIN(number)}.click(); return 1`);
  await waitFor(() => shell(`return qa('.pop .lane .msg').length === 2`));
  const at = await shell(
    `const left = (el) => el.getBoundingClientRect().left; const right = (el) => el.getBoundingClientRect().right;
     const outside = q('.pop .msgs > .msg'); const lane = q('.pop .lane'); const inside = q('.pop .lane .msg');
     const rows = qa('.pop .msgs > :is(.msg, .lane)').map((row) => row.getBoundingClientRect());
     return { rowEdges: [left(outside), right(outside)], laneEdges: [left(lane), right(lane)], avatars: [left(outside.querySelector('.av')), left(inside.querySelector('.av'))], text: [left(outside.querySelector('.body')), left(inside.querySelector('.body'))], isStacked: rows.every((row, index) => index === 0 || row.top >= rows[index - 1].bottom - 0.5) }`,
  );
  check(
    'the private lane bleeds like a row, its avatars and text line up with the rows outside, and nothing overlaps',
    isSame(at.rowEdges[0], at.laneEdges[0]) &&
      isSame(at.rowEdges[1], at.laneEdges[1]) &&
      isSame(at.avatars[0], at.avatars[1]) &&
      isSame(at.text[0], at.text[1]) &&
      at.isStacked,
    JSON.stringify(at),
  );
  const flat = await shell(
    `const lane = q('.pop .lane'); const style = getComputedStyle(lane); return { background: style.backgroundColor, border: style.borderTopStyle, dividers: qa('.pop .lane .msg').some((row) => getComputedStyle(row).borderTopWidth !== '0px') }`,
  );
  check(
    'the lane keeps its dashed border with no fill and no dividers between rows',
    flat.border === 'dashed' && flat.background === 'rgba(0, 0, 0, 0)' && !flat.dividers,
    JSON.stringify(flat),
  );
  await shell(`q('.pop .lane .msg .mdel').click(); return 1`);
  const inLane = await waitFor(
    async () => (await shell(`return !!q('.pop .lane .rowconfirm')`)) && confirmState(owner),
  );
  const laneAt = await shell(
    `const row = qa('.pop .lane .msg.doomed').at(-1).getBoundingClientRect(); const box = q('.pop .lane .rowconfirm').getBoundingClientRect(); return [row.left, row.right, row.bottom, box.left, box.right, box.top]`,
  );
  check(
    'a confirm for a message in the lane sits inside the lane, on the row’s edges',
    inLane && isSame(laneAt[0], laneAt[3]) && isSame(laneAt[1], laneAt[4]) && isSame(laneAt[2], laneAt[5]),
    JSON.stringify({ inLane, laneAt }),
  );
  await shot('16-owner-lane-delete');
  await owner.pressKey('Escape');
  await shell(CLOSE);
}

export async function ownerDeletes(context) {
  const { check, owner, guest, api, pageId, say, thread, mine, focus } = context;
  const { shell, shot, mouse } = owner;
  await focus();
  const view = await api(`/api/pages/${pageId}`);
  const number = view.threads.findIndex((item) => item.id === thread.id) + 1;
  await shell(`${PIN(number)}.click(); return 1`);
  await waitFor(() => shell(`return ${ROWS}.length === 4`));
  check(
    'the owner can delete any message: a trash button on every row, and none in the header',
    await shell(
      `return ${ROWS}.every((row) => !!row.querySelector('.mdel')) && !q('.pop .thead .hb[aria-label=Delete]')`,
    ),
  );
  const hover = await edges(owner, `${ROWS}[2]`);
  await mouse('mouseMoved', (hover[0] + hover[1]) / 2, (hover[2] + hover[3]) / 2);
  const shown = await waitFor(() =>
    shell(
      `const opacity = (row) => getComputedStyle(row.querySelector('.mdel')).opacity; return ${ROWS}.map(opacity).join() === '0,0,1,0' && getComputedStyle(${ROWS}[2]).backgroundColor !== 'rgba(0, 0, 0, 0)'`,
    ),
  );
  check('hovering a guest reply shows its trash and washes the row, and only that one', shown);
  await shot('12-owner-delete-hover');
  await mouse('mouseMoved', 4, 4);
  await shell(`${TRASH(1)}.focus(); return 1`);
  check(
    'a trash button shows when it has keyboard focus',
    await waitFor(() => shell(`return getComputedStyle(${TRASH(1)}).opacity === '1'`)),
  );
  await shell(`${TRASH(1)}.blur(); return 1`);
  const ask = await say({ body: 'Which commit broke it?', parentId: thread.id, ask: true });
  await askedWhileWorking({ ...context, ask });
  await questionAndAnswer({ ...context, ask });
  await oneConfirmAtATime(context);
  await singleAndBusy(context);
  await goneUnderneath({ check, owner, guest, mine: mine.at(-1) });
  const spare = await wholeThread({ check, owner, say, anchor: thread.anchor });
  await laneRhythm({ ...context, number });
  return spare;
}

const SHEET_ROWS = `qa('.sheet .msg')`;

const tapRow = async (driver, index) => {
  await driver.shell(
    `${SHEET_ROWS}[${index}].scrollIntoView({ block: 'center' }); await new Promise((later) => requestAnimationFrame(() => requestAnimationFrame(later))); return 1`,
  );
  const [left, , top, bottom] = await edges(driver, `${SHEET_ROWS}[${index}].querySelector('.who')`);
  await driver.click(left + 40, (top + bottom) / 2);
};

const sheetConfirm = (driver) =>
  driver.shell(
    `const box = q('.sheet .rowconfirm'); return box && { text: box.querySelector('span').textContent, yes: box.querySelector('.btn.danger').textContent, focus: R.activeElement?.textContent ?? '' }`,
  );

export async function tapToSelect({ check, tab, index }) {
  const { shell } = tab;
  await tapRow(tab, index);
  const shown = await waitFor(() => shell(`return !!q('.sheet .msg.selected .rowact')`));
  const [bodyAt, buttonAt, rowAt] = await stillEdges(tab, [
    `${SHEET_ROWS}[${index}].querySelector('.body')`,
    `${SHEET_ROWS}[${index}].querySelector('.rowact')`,
    `${SHEET_ROWS}[${index}]`,
  ]);
  const look = await shell(
    `const button = ${SHEET_ROWS}[${index}].querySelector('.rowact'); const style = getComputedStyle(button); return { color: style.color, red: getComputedStyle(q('.ui')).getPropertyValue('--red-strong').trim(), height: button.getBoundingClientRect().height, background: getComputedStyle(${SHEET_ROWS}[${index}]).backgroundColor }`,
  );
  check(
    'phone: tapping a message selects it and shows a red Delete under its text, in the message column',
    shown &&
      isSame(bodyAt[0], buttonAt[0]) &&
      buttonAt[2] >= bodyAt[3] &&
      buttonAt[3] <= rowAt[3] &&
      look.height >= 32 &&
      look.background !== 'rgba(0, 0, 0, 0)',
    JSON.stringify({ bodyAt, buttonAt, rowAt, look }),
  );
}

async function openPhoneConfirm({ check, tab, index, text, yes }) {
  const { shell } = tab;
  await tapToSelect({ check, tab, index });
  await shell(`${SHEET_ROWS}[${index}].querySelector('.rowact').click(); return 1`);
  const asked = await waitFor(async () => {
    const state = await sheetConfirm(tab);
    return state?.focus === 'Cancel' && state;
  });
  const [doomedAt, textAt, confirmAt, rowAt] = await stillEdges(tab, [
    `q('.sheet .msg.doomed')`,
    `q('.sheet .rowconfirm span')`,
    `q('.sheet .rowconfirm')`,
    `${SHEET_ROWS}[${index}].querySelector('.body')`,
  ]);
  check(
    'phone: Delete opens the confirm, its text on the message column and its edges on the row’s',
    asked?.text === text &&
      asked.yes === yes &&
      isSame(textAt[0], rowAt[0]) &&
      isSame(doomedAt[0], confirmAt[0]) &&
      isSame(doomedAt[1], confirmAt[1]),
    JSON.stringify({ asked, doomedAt, textAt, confirmAt, rowAt }),
  );
}

export async function phoneDeletesOwn({ check, tab, pins }) {
  const { shell, shot } = tab;
  await tapToSelect({ check, tab, index: 0 });
  await tapRow(tab, 0);
  check(
    'phone: tapping the selected message again deselects it',
    await waitFor(() => shell(`return !q('.sheet .msg.selected') && !q('.sheet .rowact')`)),
  );
  await tapToSelect({ check, tab, index: 0 });
  await shot('17-phone-delete-selected');
  const header = await edges(tab, `q('.sheet .quote') ?? q('.sheet .thead')`);
  await tab.click(200, (header[2] + header[3]) / 2);
  check('phone: tapping elsewhere deselects it', await waitFor(() => shell(`return !q('.sheet .msg.selected')`)));
  await openPhoneConfirm({ check, tab, index: 0, text: 'This deletes the whole thread.', yes: 'Delete thread' });
  await shot('18-phone-delete-confirm');
  await shell(`q('.ui').dataset.theme = 'dark'; return 1`);
  await shot('18-phone-delete-confirm-dark');
  await shell(`q('.ui').dataset.theme = 'light'; return 1`);
  await shell(`q('.sheet .rowconfirm .btn.danger').click(); return 1`);
  const told = await waitFor(() => shell(`return /Thread deleted/.test(q('.toast')?.textContent ?? '')`));
  const gone = await waitFor(() => shell(`return !q('.sheet') && qa('button.pin').length === ${pins - 1}`));
  check(
    'phone: Delete thread closes the sheet, drops the pin and says Thread deleted',
    told && gone,
    JSON.stringify({ told, gone, pins: await shell(`return qa('button.pin').length`), wanted: pins - 1 }),
  );
}

export async function phoneConfirmsOnThread({ check, tab }) {
  const { shell, shot, pressKey } = tab;
  await waitFor(() => shell(`return ${SHEET_ROWS}.length > 3`));
  const count = await shell(`return ${SHEET_ROWS}.length`);
  const row = await shell(
    `return ${SHEET_ROWS}.findIndex((item) => item.querySelector('.body').textContent === 'Is p95 worth adding?')`,
  );
  await openPhoneConfirm({
    check,
    tab,
    index: row,
    text: 'This deletes the question and the agent’s answers.',
    yes: 'Delete',
  });
  await shot('19-phone-delete-thread-confirm');
  await shell(`q('.ui').dataset.theme = 'dark'; return 1`);
  await shot('19-phone-delete-thread-confirm-dark');
  await shell(`q('.ui').dataset.theme = 'light'; return 1`);
  await pressKey('Escape');
  check(
    'phone: Escape closes only the confirm, and the sheet stays',
    await waitFor(() => shell(`return !q('.sheet .rowconfirm') && !!q('.sheet') && ${SHEET_ROWS}.length === ${count}`)),
  );
}
