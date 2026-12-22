import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  checks,
  connect,
  driverFor,
  faces,
  finisher,
  listen,
  pageLink,
  peopleRows,
  startChrome,
  testPage,
  throwawayFusen,
  waitFor,
} from './e2e-lib.mjs';

const ACCOUNT = process.env.E2E_CF_ACCOUNT;
if (!ACCOUNT || !process.env.CLOUDFLARE_API_TOKEN) {
  throw new Error('set CLOUDFLARE_API_TOKEN (a token that can edit Workers) and E2E_CF_ACCOUNT (an account id)');
}
const WORKER = process.env.E2E_CF_WORKER ?? 'fusen-e2e';
const SLOW_MS = 20_000;
const here = fs.mkdtempSync(path.join(os.tmpdir(), 'fusen-cloud-'));
console.log(`work folder: ${here}`);
const shots = path.join(here, 'shots');
fs.mkdirSync(shots);
const PORT = Number(process.env.E2E_PORT ?? 4787);
const BIN = path.resolve(process.argv[2] ?? 'dist/fusen');
const fusen = throwawayFusen({ bin: BIN, port: PORT, folder: here, session: 'e2e-cloud' });
const { check, report } = checks();

const page = (version, end) =>
  testPage({
    title: 'Cloud test',
    heading: 'Rollout plan',
    version,
    lead: 'We move the queue to the new cluster on Monday.',
    end,
  });
fs.writeFileSync(path.join(fusen.project, 'plan.html'), page('v1', 'Rollback is manual.'));

const connected = fusen.run('connect', 'cloudflare', '--name', WORKER, '--account', ACCOUNT, '--yes', '--replace');
const worker = connected.match(/^Connected: (https:\/\/\S+\.workers\.dev)$/m)?.[1];
check('fusen deploys the Worker', worker, worker);
const opened = fusen.run('open', 'plan.html', '--session', 'e2e-cloud', '--title', 'Rollout plan');
const shellURL = opened.match(pageLink(PORT))[0];
const pageId = shellURL.match(/p_[0-9a-f]+/)[0];

const { onFinish, finish } = finisher();
process.on('exit', () => {
  finish();
  fusen.stop();
});
async function browser(screen) {
  const chrome = await startChrome(here);
  const driver = driverFor(await connect(await chrome.newTab()), shots);
  onFinish(() => {
    driver.close();
    chrome.kill();
  });
  await driver.start(screen);
  return driver;
}
const open = async (driver, url) => {
  await driver.cdp('Page.navigate', { url });
  return waitFor(() => driver.shell(`return !!q('.toolbar') && !!document.querySelector('#fusen-page')`), SLOW_MS);
};
const inMode = (driver) => driver.inPage(`return document.documentElement.dataset.fusenMode`);
const pins = (driver) => driver.shell(`return qa('button.pin').length`);
const toast = (driver) => driver.shell(`return q('.toast')?.textContent ?? ''`);
const peopleLine = async (driver) => {
  const rows = await peopleRows(driver);
  return rows.join(' | ');
};
async function comment(driver, { at, text, name }) {
  const before = await pins(driver);
  await driver.shell(`tool('Comment').click(); return 1`);
  await waitFor(async () => (await inMode(driver)) === 'comment');
  const spot = await driver.inPage(
    `const r = document.getElementById(${JSON.stringify(at)}).getBoundingClientRect(); return { x: r.left + 60, y: r.top + 8 }`,
  );
  await driver.click(spot.x, spot.y);
  await waitFor(() => driver.shell(`return !!q('.pop textarea')`));
  if (name) {
    await driver.shell(`q('.pop input.name').focus(); return 1`);
    await driver.typeText(name);
  }
  await driver.shell(`q('.pop textarea').focus(); return 1`);
  await driver.typeText(text);
  await driver.shell(`sendBtn().click(); return 1`);
  return waitFor(async () => (await pins(driver)) === before + 1, SLOW_MS);
}
const openPin = (driver, number) =>
  driver.shell(`qa('button.pin').find((pin) => parseInt(pin.textContent) === ${number}).click(); return 1`);
const cloudflare = async () => {
  const sharing = await fusen.api(`/api/pages/${pageId}/sharing`);
  return sharing.targets.find((target) => target.name === 'cloudflare') ?? {};
};
const laptop = await browser();
async function didAskPrivately(number, text) {
  await openPin(laptop, number);
  await waitFor(() => laptop.shell(`return q('.pop .tnum')?.textContent === '#${number}'`));
  await laptop.shell(`q('.pop textarea').focus(); return 1`);
  await laptop.typeText(text);
  await laptop.shell(`q('.caret').click(); return 1`);
  await waitFor(() => laptop.shell(`return !!q('.splitmenu')`));
  await laptop.shell(
    `qa('.splitmenu [role=menuitemradio]').find((row) => row.querySelector('b').textContent === 'Ask agent privately').click(); return 1`,
  );
  await laptop.shell(`sendBtn().click(); return 1`);
  const isInLane = Boolean(
    await waitFor(() => laptop.shell(`return q('.pop .lane')?.textContent.includes(${JSON.stringify(text)})`)),
  );
  await laptop.shell(`q('.pop .hb[aria-label=Close]').click(); return 1`);
  return isInLane;
}
const ROWS = `qa('.pop .msg')`;
const TRASH = (row) => `${ROWS}[${row}].querySelector('.mdel')`;
const BODIES = `${ROWS}.map((row) => row.querySelector('.body').textContent)`;
const switchIn = (label) => laptop.shell(`q('button.switch[aria-label="${label}"]').click(); return 1`);
const press = async (selector) => {
  await waitFor(() => laptop.shell(`return q(${JSON.stringify(selector)})?.disabled === false`), SLOW_MS);
  await laptop.shell(`q(${JSON.stringify(selector)}).click(); return 1`);
};
const openShare = async () => {
  await laptop.shell(`tool('Share').click(); return 1`);
  return waitFor(() => laptop.shell(`return !!q('button.switch[aria-label="Cloudflare"]')`), SLOW_MS);
};

await open(laptop, shellURL);
check('the author has the page open', await laptop.shell(`return !!tool('Share')`));
check(
  'the author comments',
  await comment(laptop, { at: 'lead', text: 'Is Monday too soon?' }),
  `${await pins(laptop)} pins`,
);
check('the author asks the agent privately', await didAskPrivately(1, 'Draft a rollback note for me'));
const target = await cloudflare();
check('Cloudflare is set up and ready', target.ready === true, JSON.stringify(target));
await openShare();
await switchIn('Cloudflare');
await press('.confirm .btn.ink');
const outcome = await waitFor(async () => {
  const published = await cloudflare();
  const said = await toast(laptop);
  return published.link ?? (/Couldn't/.test(said) && said);
}, SLOW_MS * 2);
const link = String(outcome).startsWith('https:') ? outcome : null;
check('publishing gives a workers.dev link', /^https:\/\/.+\.workers\.dev\/s\//.test(link ?? ''), outcome);
if (!link) {
  throw new Error('nothing more to test without a link');
}
await laptop.shot('cloud-01-published');
await laptop.pressKey('Escape');

const visitor = await browser();
const threadText = async (number) => {
  await openPin(visitor, number);
  const text = await waitFor(() => visitor.shell(`return q('.pop .msgs')?.innerText ?? ''`));
  await visitor.shell(`q('.pop .hb[aria-label=Close]')?.click(); return 1`);
  return text;
};
check('the link opens for a collaborator', await open(visitor, link));
check(
  'the collaborator sees the published page',
  /new cluster/.test(
    await waitFor(() => visitor.inPage(`return document.getElementById('lead').textContent`), SLOW_MS),
  ),
);
check(
  'a collaborator has Comment, Comments and ⋯, no Share and no agent status',
  await visitor.shell(
    `return !!tool('Comment') && !!tool('Comments') && !!tool('More') && !tool('Share') && !q('.toolbar .status')`,
  ),
);
check(
  "the collaborator sees the author's comment but not the private ask",
  (await waitFor(async () => (await pins(visitor)) === 1, SLOW_MS)) &&
    /Monday too soon/.test(await threadText(1)) &&
    !/rollback note/.test(await threadText(1)),
  await threadText(1),
);
check(
  'the collaborator sees the author is here, on their computer',
  (await waitFor(async () => (await faces(visitor)) === '2 here: you, Owner', SLOW_MS)) &&
    (await peopleLine(visitor)) === 'Y You Here now | O Owner On their computer',
  `${await faces(visitor)} · ${await peopleLine(visitor)}`,
);
check(
  'the author sees a guest arrive on the Cloudflare link, with a note',
  (await waitFor(async () => (await faces(laptop)) === '2 here: you, Guest', SLOW_MS)) &&
    /Guest opened the page/.test(await toast(laptop)),
  `${await faces(laptop)} · ${await toast(laptop)}`,
);

check(
  'the collaborator names themself and comments',
  await comment(visitor, { at: 'end', text: 'Who runs the rollback?', name: 'Ana' }),
);
const fromAna = await waitFor(async () => {
  const view = await fusen.api(`/api/pages/${pageId}`);
  return view.threads.find((thread) => thread.author === 'guest' && thread.guestName === 'Ana');
}, SLOW_MS);
check("the collaborator's comment reaches the author's fusen", fromAna?.body === 'Who runs the rollback?');
check(
  "it shows on the author's page with a note",
  await waitFor(async () => (await pins(laptop)) === 2 && /Ana commented/.test(await toast(laptop)), SLOW_MS),
  await toast(laptop),
);
check(
  "the author's list shows the collaborator by name, on the Cloudflare link",
  await waitFor(async () => (await peopleLine(laptop)) === 'Y You Here now | A Ana On the Cloudflare link', SLOW_MS),
  await peopleLine(laptop),
);

await openPin(laptop, 2);
await waitFor(() => laptop.shell(`return q('.pop .tnum')?.textContent === '#2'`));
await laptop.shell(`q('.pop textarea').focus(); return 1`);
await laptop.typeText('I do, from the runbook.');
await laptop.shell(`sendBtn().click(); return 1`);
await laptop.shell(`q('.pop .hb[aria-label=Close]').click(); return 1`);
check(
  "the author's reply shows up for the collaborator without a reload",
  await waitFor(async () => /from the runbook/.test(await threadText(2)), SLOW_MS),
);
await visitor.shot('cloud-02-collaborator');

fs.writeFileSync(path.join(fusen.project, 'plan.html'), page('v2', 'Rollback runs from the runbook.'));
await waitFor(() => laptop.shell(`return unpublishedPill()?.querySelector('.btn.ink')?.disabled === false`), SLOW_MS);
await laptop.shell(`unpublishedPill().querySelector('.btn.ink').click(); return 1`);
check(
  'the collaborator is told the page was updated, and sees the new version',
  await waitFor(
    async () =>
      /The owner updated the page/.test(await toast(visitor)) &&
      /from the runbook/.test(await visitor.inPage(`return document.getElementById('end').textContent`)),
    SLOW_MS * 2,
  ),
  await toast(visitor),
);

fs.writeFileSync(
  path.join(fusen.project, 'plan.html'),
  page('v2', 'Rollback runs from the runbook.').replace('</style>', 'h1{color:green}</style>'),
);
check(
  'a style-only edit shows the author an update to publish',
  await waitFor(() => laptop.shell(`return unpublishedPill()?.querySelector('.btn.ink')?.disabled === false`), SLOW_MS),
);
await laptop.shell(`unpublishedPill().querySelector('.btn.ink').click(); return 1`);
const visitorMarks = () =>
  visitor.inPage(`return [...document.querySelectorAll('[data-fusen-changed]')].map((e) => e.tagName).join()`);
check(
  'the collaborator gets the restyled version on Cloudflare, with only the heading marked',
  await waitFor(async () => (await visitorMarks()) === 'H1', SLOW_MS * 2),
  await visitorMarks(),
);
check(
  "the collaborator's heading really is green",
  (await visitor.inPage(`return getComputedStyle(document.querySelector('h1')).color`)) === 'rgb(0, 128, 0)',
);

await openShare();
await switchIn('On my phone');
const phoneLink = await waitFor(async () => {
  const published = await cloudflare();
  return published.phone;
}, SLOW_MS);
check('the phone switch gives a one-time link', /\?phone=/.test(phoneLink ?? ''));
await laptop.pressKey('Escape');
const phone = await browser({ width: 390, height: 844, mobile: true });
const SHEET_ROWS = `qa('.sheet .msg')`;
const isSame = (a, b) => Math.abs(a - b) < 0.6;
async function stillEdges(exprs) {
  const read = () =>
    phone.shell(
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

const edges = (expr) =>
  phone.shell(`const box = (${expr}).getBoundingClientRect(); return [box.left, box.right, box.top, box.bottom]`);
const tapRow = async (index) => {
  await phone.shell(
    `${SHEET_ROWS}[${index}].scrollIntoView({ block: 'center' }); await new Promise((later) => requestAnimationFrame(() => requestAnimationFrame(later))); return 1`,
  );
  const [left, , top, bottom] = await edges(`${SHEET_ROWS}[${index}].querySelector('.who')`);
  await phone.click(left + 40, (top + bottom) / 2);
};

async function tapToSelect(index) {
  await tapRow(index);
  const shown = await waitFor(() => phone.shell(`return !!q('.sheet .msg.selected .rowact')`));
  const [bodyAt, buttonAt, rowAt] = await stillEdges([
    `${SHEET_ROWS}[${index}].querySelector('.body')`,
    `${SHEET_ROWS}[${index}].querySelector('.rowact')`,
    `${SHEET_ROWS}[${index}]`,
  ]);
  const look = await phone.shell(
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
await phone.cdp('Page.navigate', { url: phoneLink });
await waitFor(() => phone.evalIn(null, `return !!document.querySelector('button')`), SLOW_MS);
await phone.evalIn(null, `document.querySelector('button').click(); return 1`);
check('the phone opens the page as the author', await waitFor(() => phone.shell(`return !!q('.toolbar')`), SLOW_MS));
check(
  'on the phone, the author sees Ana and not themself',
  await waitFor(async () => (await faces(phone)) === '2 here: you, Ana', SLOW_MS),
  await faces(phone),
);
check(
  'the collaborator still sees one Owner, not two',
  await waitFor(async () => (await faces(visitor)) === '2 here: you, Owner', SLOW_MS),
  await faces(visitor),
);
check(
  "the author's phone has both threads",
  await waitFor(async () => (await pins(phone)) === 2, SLOW_MS),
  `${await pins(phone)} pins`,
);
await openPin(phone, 1);
check(
  'and, unlike the collaborator, sees the private ask',
  await waitFor(() => phone.shell(`return q('.sheet')?.innerText.includes('Draft a rollback note') ?? false`), SLOW_MS),
  await phone.shell(`return q('.sheet')?.innerText.slice(0, 160) ?? 'no sheet'`),
);
await phone.shot('cloud-03-phone');
await phone.pressKey('Escape');

check(
  'the collaborator adds another comment',
  await comment(visitor, { at: 'title', text: 'Please remove this one' }),
  `${await pins(visitor)} pins`,
);
check(
  "it shows on the author's phone",
  await waitFor(async () => (await pins(phone)) === 3, SLOW_MS),
  `${await pins(phone)} pins`,
);
await openPin(phone, 3);
await waitFor(() => phone.shell(`return qa('.sheet .msg').length === 1`), SLOW_MS);
await tapToSelect(0);
await phone.shell(`q('.sheet .msg.selected .rowact').click(); return 1`);
check(
  'the phone says deleting the first message deletes the thread',
  await waitFor(
    () => phone.shell(`return q('.sheet .rowconfirm span')?.textContent === 'This deletes the whole thread.'`),
    SLOW_MS,
  ),
);
await phone.shell(`q('.sheet .rowconfirm .btn.danger').click(); return 1`);
check(
  "the phone deletes the collaborator's thread and it goes from the phone",
  await waitFor(async () => (await pins(phone)) === 2, SLOW_MS),
  `${await pins(phone)} pins`,
);
check(
  "the collaborator's tab sees the thread disappear",
  await waitFor(async () => (await pins(visitor)) === 2, SLOW_MS),
  `${await pins(visitor)} pins`,
);
check(
  'fusen takes the delete: the thread is gone from the author’s page',
  await waitFor(async () => {
    const view = await fusen.api(`/api/pages/${pageId}`);
    return view.threads.length === 2 && view.threads.every((thread) => thread.body !== 'Please remove this one');
  }, SLOW_MS),
);

await openPin(visitor, 2);
await waitFor(() => visitor.shell(`return q('.pop .tnum')?.textContent === '#2'`));
await visitor.shell(`q('.pop textarea').focus(); return 1`);
await visitor.typeText('Thanks, that works.');
await visitor.shell(`sendBtn().click(); return 1`);
await waitFor(() => visitor.shell(`return ${ROWS}.length === 3`));
await openPin(phone, 2);
check(
  'the phone sees the collaborator’s reply',
  await waitFor(() => phone.shell(`return qa('.sheet .msg').length === 3`), SLOW_MS),
);
await tapToSelect(2);
await phone.shell(`q('.sheet .msg.selected .rowact').click(); return 1`);
check(
  'the phone asks before deleting one reply, and says what goes',
  await waitFor(
    () => phone.shell(`return q('.sheet .rowconfirm span')?.textContent === 'Delete this message?'`),
    SLOW_MS,
  ),
);
await phone.shot('cloud-04-phone-delete-reply');
await phone.shell(`q('.sheet .rowconfirm .btn.danger').click(); return 1`);
check(
  'the phone deletes only that reply: the thread and its pin stay',
  await waitFor(
    async () => (await phone.shell(`return qa('.sheet .msg').length`)) === 2 && (await pins(phone)) === 2,
    SLOW_MS,
  ),
);
check(
  'the collaborator’s tab loses the reply, and fusen too, and the thread stays',
  await waitFor(async () => {
    const view = await fusen.api(`/api/pages/${pageId}`);
    const thread = view.threads.find((item) => item.id === fromAna.id);
    return (
      (await visitor.shell(`return ${ROWS}.length`)) === 2 &&
      thread?.replies.length === 1 &&
      thread.replies.every((reply) => reply.body !== 'Thanks, that works.')
    );
  }, SLOW_MS),
);
await phone.pressKey('Escape');

await visitor.shell(`${TRASH(0)}.click(); return 1`);
check(
  'the collaborator is told it will show as “Message deleted”',
  await waitFor(
    () =>
      visitor.shell(
        `return q('.pop .rowconfirm span')?.textContent === 'Others replied, so it shows as “Message deleted”.'`,
      ),
    SLOW_MS,
  ),
);
await visitor.shell(`q('.pop .rowconfirm .btn.danger').click(); return 1`);
check(
  'it shows “Message deleted” for the collaborator',
  await waitFor(
    () =>
      visitor.shell(
        `return ${ROWS}[0]?.classList.contains('gone') && ${ROWS}[0].querySelector('.body').textContent === 'Message deleted'`,
      ),
    SLOW_MS,
  ),
  await visitor.shell(`return ${BODIES}.join(' | ')`),
);
await visitor.shell(`q('.pop .hb[aria-label=Close]').click(); return 1`);
check(
  'fusen keeps the placeholder, empty and withdrawn, and the laptop shows “Message deleted”',
  await waitFor(async () => {
    const view = await fusen.api(`/api/pages/${pageId}`);
    const thread = view.threads.find((item) => item.id === fromAna.id);
    if (thread?.withdrawn !== true || thread.body !== '') {
      return false;
    }
    await openPin(laptop, 2);
    const seen = await waitFor(
      () =>
        laptop.shell(
          `return ${ROWS}[0]?.classList.contains('gone') && ${ROWS}[0].querySelector('.body').textContent === 'Message deleted'`,
        ),
      SLOW_MS,
    );
    await laptop.shell(`q('.pop .hb[aria-label=Close]')?.click(); return 1`);
    return seen;
  }, SLOW_MS),
);

await laptop.cdp('Page.navigate', { url: 'about:blank' });
check(
  'when the laptop tab closes, the collaborator sees the author on their phone',
  await waitFor(async () => (await peopleLine(visitor)) === 'Y You Here now | O Owner On their phone', SLOW_MS),
  await peopleLine(visitor),
);
await phone.cdp('Page.navigate', { url: 'about:blank' });
check(
  'when the phone closes too, the collaborator is alone',
  await waitFor(async () => (await faces(visitor)) === '', SLOW_MS),
  await faces(visitor),
);

const statusOn = (driver) => driver.shell(`return q('.toolbar .status')?.getAttribute('aria-label') ?? ''`);
const phoneStatus = () => statusOn(phone);
const bothSay = async (want) => {
  const mine = await statusOn(laptop);
  return want.test(mine) && mine === (await phoneStatus());
};
await open(laptop, shellURL);
check(
  'with the laptop tab open again, the collaborator sees the author',
  await waitFor(async () => (await faces(visitor)) === '2 here: you, Owner', SLOW_MS),
  await faces(visitor),
);
fusen.stop();
check(
  "when fusen stops, the author leaves the collaborator's bar",
  await waitFor(async () => (await faces(visitor)) === '', SLOW_MS),
  await faces(visitor),
);
check(
  'with the laptop off, the collaborator still comments',
  await comment(visitor, { at: 'title', text: 'Anyone around?' }),
);
await open(phone, link);
check(
  "the author's phone says the laptop is off",
  await waitFor(async () => /^Agent isn’t connected$/.test(await phoneStatus()), SLOW_MS),
  await phoneStatus(),
);
const reopened = fusen.run('open', 'plan.html', '--session', 'e2e-cloud', '--title', 'Rollout plan');
check('fusen starts again on the same page', reopened.includes(pageId), reopened.trim());
check(
  'the comment written while it was off reaches fusen',
  await waitFor(async () => {
    const view = await fusen.api(`/api/pages/${pageId}`);
    return view.threads.some((thread) => thread.body === 'Anyone around?' && thread.guestName === 'Ana');
  }, SLOW_MS),
);
check(
  'the laptop tab picks it up without a reload',
  await waitFor(async () => (await pins(laptop)) === 3, SLOW_MS),
  `${await pins(laptop)} pins`,
);
check(
  'with the laptop back but no agent listening there, the phone says what the laptop says',
  await waitFor(() => bothSay(/^Agent isn’t connected$/), SLOW_MS),
  `${await statusOn(laptop)} / ${await phoneStatus()}`,
);
const agent = await listen({
  bin: BIN,
  env: fusen.env,
  cwd: fusen.project,
  session: 'e2e-cloud',
  seconds: 60,
  api: fusen.api,
  pageId,
});
check(
  'once an agent listens on the laptop, the phone says so too',
  await waitFor(() => bothSay(/^Agent is (listening \(Claude Code\)|working)/), SLOW_MS),
  `${await statusOn(laptop)} / ${await phoneStatus()}`,
);
agent.child.kill();
await phone.cdp('Page.navigate', { url: 'about:blank' });

const owner = JSON.parse(fs.readFileSync(path.join(fusen.home, 'cloudflare.json'), 'utf8'));
const aMinuteAgo = new Date(Date.now() - 60_000).toISOString();
const expired = await fetch(`${owner.url}/_owner/pages/${pageId}`, {
  method: 'PATCH',
  headers: { authorization: `Bearer ${owner.secret}`, 'content-type': 'application/json' },
  body: JSON.stringify({ expiresAt: aMinuteAgo }),
});
check('the Worker takes the new expiry', expired.ok, String(expired.status));
const notice = () =>
  visitor.evalIn(null, `return document.querySelector('fusen-root') ? '' : document.body?.innerText ?? ''`);
check(
  "the collaborator's open tab leaves the page for a notice that the link stopped working",
  await waitFor(async () => /This link has expired|This link doesn't work/.test(await notice()), SLOW_MS),
  await notice(),
);
const afterExpiry = await fetch(link);
check('an expired link no longer opens', [404, 410].includes(afterExpiry.status), String(afterExpiry.status));

await open(laptop, shellURL);
await openShare();
await switchIn('Cloudflare');
await press('.confirm.off .btn.danger');
const isGone = Boolean(
  await waitFor(async () => {
    const response = await fetch(link);
    return response.status === 404;
  }, SLOW_MS),
);
check('turning Cloudflare off takes the link down', isGone);

finish();
report();
