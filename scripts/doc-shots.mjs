import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { connect, driverFor, finisher, listen, sleep, startChrome, throwawayFusen, waitFor } from './e2e-lib.mjs';

const BIN = path.resolve(process.argv[2] ?? 'dist/fusen');
const OUT = path.resolve('site/static/img');
const PORT = Number(process.env.SHOTS_PORT ?? 4767);
const here = fs.mkdtempSync(path.join(os.tmpdir(), 'fusen-shots-'));
const fusen = throwawayFusen({ bin: BIN, port: PORT, folder: here, session: 'docs' });
// A fake HOME, but gh keeps the real login.
fusen.env.GH_CONFIG_DIR ??= path.join(os.homedir(), '.config', 'gh');
fusen.env.HOME = path.join(here, 'me');

const SHOP = 'code/shop';
const OTHER_PAGES = [
  { folder: 'notes', file: 'roadmap.html', title: 'Q1 roadmap', lead: 'Three bets for the quarter.' },
  { folder: 'code/growth', file: 'onboarding.html', title: 'Onboarding emails, draft 2', lead: 'Five emails.' },
  { folder: 'code/search', file: 'eval.html', title: 'Search ranking eval, week 49', lead: 'nDCG is up.' },
  { folder: SHOP, file: 'migration.html', title: 'Orders table migration plan', lead: 'Two steps.' },
  { folder: SHOP, file: 'pricing.html', title: 'Pricing page, three options', lead: 'Option B has a yearly toggle.' },
];
const sidePage = ({ title, lead }) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title>
  <style>body { font: 16px/1.6 system-ui, sans-serif; max-width: 680px; margin: 48px auto; padding: 0 24px; }</style>
  </head><body><h1>${title}</h1><p id="lead">${lead}</p></body></html>`;

function openPage({ folder, file, title, session }) {
  const cwd = path.join(fusen.env.HOME, folder);
  const said = execFileSync(BIN, ['open', file, '--session', session, '--title', title], {
    env: fusen.env,
    cwd,
    encoding: 'utf8',
  });
  return said.match(new RegExp(String.raw`http://127\.0\.0\.1:${PORT}/p/p_[0-9a-f]+/`))[0];
}

for (const page of OTHER_PAGES) {
  const folder = path.join(fusen.env.HOME, page.folder);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, page.file), sidePage(page));
  page.url = openPage({ ...page, session: page.file });
}
const shopFolder = path.join(fusen.env.HOME, SHOP);
fs.copyFileSync(path.resolve('scripts/doc-shots.html'), path.join(shopFolder, 'checkout-rca.html'));
const shellURL = openPage({
  folder: SHOP,
  file: 'checkout-rca.html',
  title: 'Checkout latency spike',
  session: 'docs',
});
const pageId = shellURL.match(/p_[0-9a-f]+/)[0];

const chrome = await startChrome(here);
const guestChrome = await startChrome(here);
const { onFinish, finish } = finisher();
onFinish(() => chrome.kill());
onFinish(() => guestChrome.kill());
process.on('exit', () => {
  finish();
  fusen.stop();
});
const agentListens = async (seconds) => {
  const { child } = await listen({
    bin: BIN,
    env: fusen.env,
    cwd: shopFolder,
    session: 'docs',
    seconds,
    api: fusen.api,
    pageId,
  });
  onFinish(() => child.kill());
  return child;
};
const threads = async () => {
  const view = await fusen.api(`/api/pages/${pageId}`);
  return view.threads;
};
async function until(check, ms = 5000) {
  const value = await waitFor(check, ms);
  if (!value) {
    throw new Error(`gave up waiting for ${check}`);
  }
  return value;
}
const isAsking = async () => {
  const all = await threads();
  return all.some((thread) => thread.status === 'sent');
};
async function agentReads() {
  while (await isAsking()) {
    await once(await agentListens(60), 'exit');
  }
}

const SCHEMES = [
  ['light', ''],
  ['dark', '-dark'],
];
async function capture({ cdp }, name, area) {
  for (const [scheme, suffix] of SCHEMES) {
    await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
    await sleep(500);
    const clip = area && { ...(await area()), scale: 1 };
    const shot = await cdp('Page.captureScreenshot', { format: 'png', ...(clip && { clip }) });
    fs.writeFileSync(path.join(OUT, `${name}${suffix}.png`), Buffer.from(shot.result.data, 'base64'));
    console.log(`saved ${name}${suffix}.png`);
  }
  await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
}
const around = ({ shell }, selectors, room = 0) =>
  shell(`const boxes = ${JSON.stringify(selectors)}.map((s) => q(s).getBoundingClientRect());
    const x = Math.max(0, Math.min(...boxes.map((b) => b.left)) - ${room});
    const y = Math.max(0, Math.min(...boxes.map((b) => b.top)) - ${room});
    const right = Math.min(innerWidth, Math.max(...boxes.map((b) => b.right)) + ${room});
    const bottom = Math.min(innerHeight, Math.max(...boxes.map((b) => b.bottom)) + ${room});
    return { x, y, width: right - x, height: bottom - y }`);
const settle = async ({ shell }) => {
  await waitFor(async () => !(await shell(`return !!q('.toast')`)), 15_000);
  await sleep(600);
};
const closeAll = async ({ shell, pressKey }) => {
  await until(async () => {
    await pressKey('Escape');
    return shell(`return !q('.pop, .card.menu, .listpop, .pal, .sharep, .splitmenu')`);
  });
};

async function compose({ shell, inPage, typeText }, { id, words, text, name }) {
  await inPage(`const node = document.getElementById(${JSON.stringify(id)}).firstChild;
    const at = node.data.indexOf(${JSON.stringify(words)}); const range = document.createRange();
    range.setStart(node, at); range.setEnd(node, at + ${words.length});
    getSelection().removeAllRanges(); getSelection().addRange(range);
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); return 1`);
  await until(() => shell(`return !!q('.bubble')`));
  await shell(`q('.bubble').click(); return 1`);
  await until(() => shell(`return !!q('.pop textarea')`));
  if (name) {
    await shell(`q('.pop input.name').focus(); return 1`);
    await typeText(name);
  }
  await shell(`q('.pop textarea').focus(); return 1`);
  await typeText(text);
}
const DESKTOP = { width: 1000, height: 720 };
const tab = driverFor(await connect(await chrome.newTab()), here);
await tab.start(DESKTOP);

const openChoices = async () => {
  await tab.shell(`q('.pop .caret').click(); return 1`);
  await until(() => tab.shell(`return !!q('.splitmenu')`));
};
async function choose(label) {
  await openChoices();
  await tab.shell(
    `qa('.splitmenu [role=menuitemradio]').find((row) => row.querySelector('b').textContent === ${JSON.stringify(label)}).click(); return 1`,
  );
  await until(() => tab.shell(`return !q('.splitmenu')`));
}
async function youPost(comment, label) {
  await compose(tab, comment);
  if (label) {
    await choose(label);
  }
  await tab.shell(`sendBtn().click(); return 1`);
  await until(() => tab.shell(`return !q('.pop textarea')`));
}
const openThread = async (number, messages) => {
  await tab.shell(`qa('button.pin').find((pin) => parseInt(pin.textContent) === ${number}).click(); return 1`);
  await until(() => tab.shell(`return qa('.pop .msg, .sheet .msg').length === ${messages}`));
};
async function shareOnWifi() {
  await tab.shell(`tool('Share').click(); return 1`);
  const wifi = `q('button.switch[aria-label="Same wifi"]')`;
  await until(() => tab.shell(`return ${wifi}?.disabled === false`), 9000);
  await tab.shell(`${wifi}.click(); return 1`);
  await until(() => tab.shell(`return q('.confirm .btn.ink')?.disabled === false`), 9000);
  await tab.shell(`q('.confirm .btn.ink').click(); return 1`);
  const link = await until(() => tab.shell(`return q('.linkrow input')?.value`), 9000);
  await tab.pressKey('Escape');
  return link;
}

await tab.navigate(OTHER_PAGES.at(-1).url);
await youPost({ id: 'lead', words: 'yearly toggle', text: 'Show the yearly price per month too.' });

await tab.navigate(shellURL);
const peak = {
  id: 'peak',
  words: '2.4 s',
  text: 'Can we show p50 too? p99 alone makes it look worse than most people felt.',
};
await youPost(peak, 'Ask agent');
const cause = { id: 'cause', words: 'one query per item', text: 'Link the PR that added this check.' };
await youPost(cause, 'Ask agent');
await agentReads();
const [first, second] = await threads();
fusen.run('reply', first.id, 'Added p50 next to it: 640 ms at the peak, against 120 ms normally.');
fusen.run('reply', second.id, 'Linked #4182 under the paragraph.');
await agentListens(600);
const link = await shareOnWifi();

const guest = driverFor(await connect(await guestChrome.newTab()), here);
await guest.start(DESKTOP);
await guest.navigate(link);
await until(() => guest.shell(`return qa('button.pin').length === 2`), 9000);
await compose(guest, {
  id: 'timeouts',
  words: '1.8%',
  text: 'Were these mostly big carts? Support heard from a few B2B customers that day.',
  name: 'Maya',
});
await guest.shell(`sendBtn().click(); return 1`);
await until(() => guest.shell(`return !q('.pop textarea')`));

await until(() => tab.shell(`return qa('button.pin').length === 3`), 9000);
await openThread(3, 1);
await tab.shell(`q('.pop textarea').focus(); return 1`);
await tab.typeText('Can you split the timeouts by cart size?');
await choose('Ask agent');
await tab.shell(`sendBtn().click(); return 1`);
await until(() => tab.shell(`return qa('.pop .msg').length === 2`));
await until(async () => !(await isAsking()), 20_000);
const all = await threads();
const third = all.find((thread) => ![first.id, second.id].includes(thread.id));
fusen.run('reply', third.id, 'Yes: 71% were carts with 20 or more items. Added the split under the stats.');
await agentListens(600);
await closeAll(tab);

async function desktop() {
  await tab.navigate(shellURL);
  await until(() => tab.shell(`return qa('button.pin').length === 3 && !!q('.status .dot.listening')`), 9000);
  await openThread(1, 2);
  await settle(tab);
  await capture(tab, 'thread');
  await closeAll(tab);

  await tab.inPage(`document.body.style.paddingBottom = '100vh'; scrollTo(0, document.body.scrollHeight); return 1`);
  await capture(tab, 'toolbar', () => around(tab, ['.toolbar'], 14));
  await tab.shell(`tool('More').click(); return 1`);
  await until(() => tab.shell(`return !!q('.card.menu')`));
  await capture(tab, 'menu', () => around(tab, ['.card.menu', '.toolbar'], 14));
  await closeAll(tab);
  await tab.inPage(`document.body.style.paddingBottom = ''; scrollTo(0, 0); return 1`);
  await tab.shell(`tool('Comments').click(); return 1`);
  await until(() => tab.shell(`return !!q('.listpop')`));
  await settle(tab);
  await capture(tab, 'comments', () => around(tab, ['.listpop']));
  await closeAll(tab);

  await compose(tab, {
    id: 'rollback',
    words: '98 min',
    text: 'Say when the rollback started, not only how long it took.',
  });
  await openChoices();
  await capture(tab, 'ask', () => around(tab, ['.splitmenu', '.pop .ract > .split']));
  await closeAll(tab);

  await tab.pressKey('p');
  await until(() => tab.shell(`return qa('.pal .item').length === ${OTHER_PAGES.length + 1}`));
  await settle(tab);
  await capture(tab, 'pages', () => around(tab, ['.pal']));
  await tab.shell(`q('.pal .item.sel .bin').click(); return 1`);
  await until(() => tab.shell(`return !!q('.pal .item.asking .ask')`));
  await capture(tab, 'pages-remove', () => around(tab, ['.pal .item.asking']));
  await closeAll(tab);

  await tab.shell(`tool('Share').click(); return 1`);
  await until(() => tab.shell(`return !!q('.linkrow input')?.value`), 9000);
  await tab.shell(`q('.linkrow button[aria-label="QR code"][aria-pressed=false]')?.click(); return 1`);
  await until(() => tab.shell(`return !!q('.qrrow')`));
  await settle(tab);
  await capture(tab, 'share-panel', () => around(tab, ['.sharep']));
  await closeAll(tab);
}

async function phone() {
  await tab.start({ width: 390, height: 844, mobile: true, scale: 3 });
  await tab.navigate(shellURL);
  await until(() => tab.shell(`return qa('button.pin').length === 3`), 9000);
  await openThread(1, 2);
  await settle(tab);
  await capture(tab, 'phone');
  await tab.shell(`q('.grab').click(); return 1`);
  await until(() => tab.shell(`return !!q('.sheet.folded')`));
  await settle(tab);
  await capture(tab, 'phone-folded');
}

await desktop();
await phone();
tab.close();
guest.close();
finish();
