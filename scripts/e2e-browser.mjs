import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { serverDown } from './e2e-down.mjs';
import { agents } from './e2e-agents.mjs';
import { threadCard } from './e2e-card.mjs';
import { commentsAndAgent } from './e2e-comments.mjs';
import { commentsInFrames } from './e2e-frames.mjs';
import { pagesAndHome } from './e2e-pages.mjs';
import { pinsOnHiddenText } from './e2e-hidden.mjs';
import { noAnswer } from './e2e-noanswer.mjs';
import { narrowAndPhone } from './e2e-responsive.mjs';
import { sharing } from './e2e-share.mjs';
import { toolbar } from './e2e-toolbar.mjs';
import {
  checks,
  connect,
  driverFor,
  listen,
  pageLink,
  startChrome,
  testPage,
  throwawayFusen,
  waitFor,
} from './e2e-lib.mjs';

const here = fs.mkdtempSync(path.join(os.tmpdir(), 'fusen-e2e-'));
console.log(`work folder: ${here}`);
const BIN = path.resolve(process.argv[2] ?? 'dist/fusen');
const SITE = process.env.FUSEN_SITE_URL;
if (!SITE) {
  throw new Error('FUSEN_SITE_URL is not set: run this through `make e2e`');
}
const shots = path.join(here, 'shots');
const PORT = Number(process.env.E2E_PORT ?? 4797);
const {
  env,
  home,
  project,
  run: fusen,
  stop: stopFusen,
  api,
} = throwawayFusen({
  bin: BIN,
  port: PORT,
  folder: here,
  session: 'e2e',
});
const { check, report } = checks();
fs.mkdirSync(shots, { recursive: true });
fs.writeFileSync(path.join(project, '.env'), 'API_KEY=not-a-real-key');
fs.writeFileSync(
  path.join(project, 'chart.svg'),
  '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="80"><rect width="200" height="80" fill="#3b82f6"/></svg>',
);
const page = (version) =>
  testPage({
    title: 'Latency RCA',
    heading: 'Latency RCA',
    version,
    lead: 'The p99 latency spiked to 2.4s after the deploy on Tuesday.',
    end: 'The end.',
    style: ' .tall{height:1600px}',
    before: '<img src="chart.svg" alt="chart"><p class="tall">Long section.</p>',
    after: `<output id="hostile" hidden></output><a id="other" href="other.html">another page</a>
<script>document.addEventListener('keydown', (e) => { if (e.key === 'c') e.preventDefault(); });</script>
<script>
  (async () => {
    const out = {};
    const tryFetch = async (name, url, init) => {
      try { const r = await fetch(url, init); out[name] = 'status ' + r.status + ' ' + (await r.text()).slice(0, 60); }
      catch (e) { out[name] = 'blocked: ' + e.name; }
    };
    await tryFetch('overview', 'http://127.0.0.1:${PORT}/api/overview');
    await tryFetch('openFile', 'http://127.0.0.1:${PORT}/api/pages', { method: 'POST', headers: { 'x-fusen': '1', 'content-type': 'application/json' }, body: JSON.stringify({ file: ${JSON.stringify(path.join(project, '.env'))} }) });
    await tryFetch('pending', 'http://127.0.0.1:${PORT}/api/pending?cwd=/');
    await tryFetch('envFile', '.env');
    try { out.shellDocument = String(parent.document.title); } catch (e) { out.shellDocument = 'blocked: ' + e.name; }
    try { out.shellStorage = String(parent.localStorage.length); } catch (e) { out.shellStorage = 'blocked: ' + e.name; }
    parent.postMessage({ fusen: 'pin', anchor: { quote: 'fake' }, x: 10, y: 10 }, '*');
    document.getElementById('hostile').textContent = JSON.stringify(out);
  })();
</script>`,
  });
fs.writeFileSync(path.join(project, 'report.html'), page('v1'));
fs.writeFileSync(path.join(project, 'other.html'), '<p>Another page, next to the report.</p>');

const opened = fusen('open', 'report.html', '--session', 'e2e', '--title', 'Latency RCA');
const shellURL = opened.match(pageLink(PORT))[0];
const pageId = shellURL.match(/p_[0-9a-f]+/)[0];
const say = async (fields) => {
  const response = await fetch(`http://127.0.0.1:${PORT}/api/pages/${pageId}/comments`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-fusen': '1' },
    body: JSON.stringify(fields),
  });
  const { comment } = await response.json();
  return comment;
};
check('fusen open gives a fusen.localhost link', shellURL, shellURL);

const chrome = await startChrome(here);
const children = [chrome.child];
process.on('exit', () => {
  for (const child of children) {
    child.kill('SIGKILL');
  }
  stopFusen();
});

const tab = driverFor(await connect(await chrome.newTab()), shots);
const { cdp, contexts, logs, shell, childFrame } = tab;
const focused = () =>
  shell(
    `const a = R.activeElement; return a ? (a.getAttribute('role')?.startsWith('menuitem') ? (a.querySelector('b') ?? a).textContent.trim() : named(a) || a.tagName) : ''`,
  );
const menuRows = () => shell(`return qa('.menu [role=menuitem]').map((row) => row.textContent.trim())`);
const readMenuOpen = () => shell(`return !!q('.menu') && tool('More').getAttribute('aria-expanded') === 'true'`);
const openMenu = () => shell(`tool('More').click(); return 1`);
const menuGone = () => waitFor(async () => !(await shell(`return !!q('.menu')`)));
const isThemeRow = (row) => /^(Dark|Light) page$/.test(row);

await tab.start();
await cdp('Page.addScriptToEvaluateOnNewDocument', {
  source: `if (window === top) { window.__heard = []; addEventListener('message', (e) => __heard.push(String(e.data && e.data.fusen) + ' ' + JSON.stringify(e.data).slice(0, 140))); }`,
});
await cdp('Page.navigate', { url: shellURL });
await waitFor(() => shell(`return !!q('.toolbar')`));
await waitFor(async () => {
  const frame = await childFrame();
  return frame && contexts.get(frame.id);
});

const agentListens = async () => {
  const listener = await listen({ bin: BIN, env, cwd: project, session: 'e2e', seconds: 180, api, pageId });
  children.push(listener.child);
  return listener;
};

const world = {
  tab,
  check,
  fusen,
  api,
  project,
  home,
  port: PORT,
  site: SITE,
  shellURL,
  pageId,
  page,
  say,
  chrome,
  shots,
  focused,
  menuRows,
  readMenuOpen,
  openMenu,
  menuGone,
  isThemeRow,
  agentListens,
};
const { idle, handOver } = await commentsAndAgent(world);
await toolbar(world);
await sharing({ ...world, handOver });
await pagesAndHome(world);
await commentsInFrames(world);
await threadCard({ check, tab, fusen, project, port: PORT });
await pinsOnHiddenText(world);
await noAnswer({ check, tab, fusen, api, project, env, bin: BIN, port: PORT, chrome, shots, shellURL });
await narrowAndPhone(world);
await agents({ check, fusen, api, project, env, bin: BIN, port: PORT });
await serverDown({ check, fusen, chrome, shots, shellURL });
idle.child.kill();

console.log('LOGS', JSON.stringify(logs.filter((l) => !l.includes('favicon')).slice(0, 30)));
tab.close();
chrome.kill();
report();
