import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const MAC_CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const LINUX_CHROMES = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'];
const CDP_TIMEOUT_MS = 30_000;

export const sleep = (ms) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

export function checks() {
  const results = [];
  const check = (name, ok, detail = '') => {
    results.push({ name, ok: Boolean(ok), detail });
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
  };
  const report = () => {
    const failed = results.filter((result) => !result.ok);
    console.log(`\n${results.length - failed.length}/${results.length} passed`);
    process.exitCode = failed.length > 0 ? 1 : 0;
  };
  return { check, report };
}

async function attempt(fn) {
  try {
    return await fn();
  } catch {
    return false;
  }
}

// Headless Chrome on Linux has no mouse, so it reports hover: none unless told it has one.
const MOUSE_FLAG =
  '--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4';

// E2E_PATIENCE stretches every wait, for machines slower than a laptop.
const PATIENCE = Number(process.env.E2E_PATIENCE ?? 1);

export const waitFor = async (fn, ms = 5000) => {
  for (const end = Date.now() + ms * PATIENCE; Date.now() < end;) {
    const value = await attempt(fn);
    if (value) {
      return value;
    }
    await sleep(100);
  }
  return fn();
};

const pageLink = (port) => new RegExp(String.raw`http://(?:fusen\.localhost|127\.0\.0\.1):${port}/p/(p_[0-9a-f]+)/`);

export function throwawayFusen({ bin, port, folder }) {
  const home = path.join(folder, 'home');
  const project = path.join(folder, 'project');
  fs.mkdirSync(project, { recursive: true });
  const env = {
    ...process.env,
    FUSEN_PORT: String(port),
    FUSEN_GUEST_PORT: String(port + 1),
    FUSEN_CONTENT_PORT: String(port + 2),
    FUSEN_HOME: home,
    FUSEN_NO_BROWSER: '1',
  };
  delete env.CLAUDE_CODE_SESSION_ID;
  const runIn = (cwd, args) => execFileSync(bin, args, { env, cwd, encoding: 'utf8' });
  const run = (...args) => runIn(project, args);
  const stop = () => {
    try {
      run('stop');
    } catch (error) {
      console.error(`fusen stop failed (it may still be on ports ${port}-${port + 2}): ${error.message}`);
    }
  };
  const root = `http://127.0.0.1:${port}`;
  const api = async (route) => {
    const response = await fetch(`${root}${route}`);
    return response.json();
  };
  const open = (file, { title, session = 'e2e', cwd = project } = {}) => {
    const said = runIn(cwd, ['open', file, '--session', session, ...(title ? ['--title', title] : [])]);
    const [url, pageId] = said.match(pageLink(port)).slice(0, 2);
    return { url, pageId };
  };
  const comment = async (pageId, fields) => {
    const response = await fetch(`${root}/api/pages/${pageId}/comments`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-fusen': '1' },
      body: JSON.stringify(fields),
    });
    const data = await response.json();
    return data.comment;
  };
  const threads = async (pageId) => {
    const view = await api(`/api/pages/${pageId}`);
    return view.threads;
  };
  return { env, home, project, run, stop, api, open, comment, threads };
}

async function debuggingPort(profile) {
  const file = path.join(profile, 'DevToolsActivePort');
  const text = await waitFor(() => fs.existsSync(file) && fs.readFileSync(file, 'utf8'), 15_000);
  if (!text) {
    throw new Error('Chrome did not start');
  }
  return Number(text.split('\n', 1)[0]);
}

function findChrome() {
  if (process.env.CHROME) {
    return process.env.CHROME;
  }
  const folders = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  const onPath = LINUX_CHROMES.flatMap((name) => folders.map((folder) => path.join(folder, name)));
  const found = [MAC_CHROME, ...onPath].find((file) => fs.existsSync(file));
  if (!found) {
    throw new Error(`Chrome not found (looked for ${LINUX_CHROMES.join(', ')} on PATH): set CHROME to its path`);
  }
  return found;
}

export async function startChrome(folder) {
  const profile = fs.mkdtempSync(path.join(folder, 'profile-'));
  const child = spawn(
    findChrome(),
    [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      '--no-first-run',
      MOUSE_FLAG,
      'about:blank',
    ],
    { stdio: 'ignore' },
  );
  const port = await debuggingPort(profile);
  const newTab = async () => {
    const response = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' });
    const tab = await response.json();
    return tab.webSocketDebuggerUrl;
  };
  return { child, newTab, kill: () => child.kill('SIGKILL') };
}

function reportsOf(tab, send) {
  const log = (line) => {
    tab.logs.push(line);
  };
  return {
    'Target.attachedToTarget': ({ targetInfo, sessionId }) => {
      if (targetInfo.type !== 'iframe') {
        return;
      }
      tab.oopifs.unshift(sessionId);
      send({ method: 'Runtime.enable', sessionId });
    },
    'Runtime.executionContextCreated': ({ context }) => {
      if (context.auxData?.isDefault) {
        tab.contexts.set(context.auxData.frameId, context.id);
      }
    },
    'Runtime.consoleAPICalled': ({ type, args }) =>
      log(`${type}: ${args.map((arg) => arg.value ?? arg.description).join(' ')}`),
    'Runtime.exceptionThrown': ({ exceptionDetails }) =>
      log(`EXC ${exceptionDetails.exception?.description ?? exceptionDetails.text}`),
    'Log.entryAdded': ({ entry }) => log(`LOG ${entry.level} ${entry.text}`),
    'Page.javascriptDialogOpening': () => send({ method: 'Page.handleJavaScriptDialog', params: { accept: true } }),
  };
}

export async function connect(address) {
  const socket = new WebSocket(address);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve);
    socket.addEventListener('error', () => reject(new Error(`could not connect to Chrome at ${address}`)));
  });
  let sent = 0;
  const waiters = new Map();
  const send = (command) => {
    sent += 1;
    socket.send(JSON.stringify({ id: sent, ...command }));
    return sent;
  };
  const failAll = (error) => {
    for (const waiter of waiters.values()) {
      waiter.reject(error);
    }
    waiters.clear();
  };
  socket.addEventListener('close', () => failAll(new Error('Chrome closed the connection')));
  socket.addEventListener('error', () => failAll(new Error('the connection to Chrome failed')));
  const tab = {
    contexts: new Map(),
    oopifs: [],
    logs: [],
    cdp: (method, params = {}, sessionId) =>
      new Promise((resolve, reject) => {
        const id = send({ method, params, ...(sessionId && { sessionId }) });
        const timer = setTimeout(() => {
          waiters.delete(id);
          reject(new Error(`${method}: no answer in ${CDP_TIMEOUT_MS} ms`));
        }, CDP_TIMEOUT_MS);
        const done = (settle) => (value) => {
          clearTimeout(timer);
          settle(value);
        };
        waiters.set(id, { method, resolve: done(resolve), reject: done(reject) });
      }),
    close: () => socket.close(),
  };
  const reported = reportsOf(tab, send);
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    const waiter = waiters.get(message.id);
    waiters.delete(message.id);
    if (message.error) {
      waiter?.reject(new Error(`${waiter.method}: ${message.error.message}`));
    } else {
      waiter?.resolve(message);
    }
    reported[message.method]?.(message.params);
  });
  return tab;
}

const SHELL_HELPERS = [
  `const R = document.querySelector('fusen-root').shadowRoot;`,
  `const q = (s) => R.querySelector(s);`,
  `const qa = (s) => [...R.querySelectorAll(s)];`,
  `const named = (el) => (el ? (el.getAttribute('aria-label') ?? el.textContent.trim()) : '');`,
  `const btn = (t) => qa('button').find((b) => b.textContent.trim().startsWith(t) || (b.getAttribute('aria-label') ?? '').startsWith(t));`,
  `const tool = (t) => qa('.toolbar button').find((b) => (b.getAttribute('aria-label') ?? '').startsWith(t));`,
  `const sendBtn = () => q('.rbox .ract > .split > .btn:not(.caret)') ?? q('.rbox .ract > .btn');`,
  `const pin = (n) => qa('button.pin').find((one) => parseInt(one.textContent) === n);`,
  `const newestPin = () => qa('button.pin').sort((a, b) => parseInt(b.textContent) - parseInt(a.textContent))[0];`,
  `const closePop = () => q('.pop .hb[aria-label=Close]').click();`,
  `const unpublishedPill = () => qa('.pill').find((pill) => /not published/.test(pill.textContent));`,
].join(' ');

// The modifiers bit Chrome's Input.dispatchKeyEvent uses for Shift.
const SHIFT = 8;

const KEY_CODES = {
  Tab: 9,
  Escape: 27,
  Enter: 13,
  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40,
  Home: 36,
  End: 35,
  c: 67,
};

function frameTools({ cdp, contexts, oopifs }) {
  const evalIn = async (contextId, expr, sessionId) => {
    const r = await cdp(
      'Runtime.evaluate',
      {
        expression: `(async () => { ${expr} })()`,
        awaitPromise: true,
        returnByValue: true,
        ...(contextId && { contextId }),
      },
      sessionId,
    );
    if (r.result?.exceptionDetails) {
      throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 400));
    }
    return r.result?.result?.value;
  };
  const childFrame = async () => {
    const tree = await cdp('Page.getFrameTree');
    return tree.result.frameTree.childFrames?.[0]?.frame;
  };
  const inPage = async (expr) => {
    const frame = await childFrame();
    if (frame) {
      return evalIn(contexts.get(frame.id), expr);
    }
    if (oopifs.length === 0) {
      throw new Error('no frame');
    }
    return evalIn(null, expr, oopifs[0]);
  };
  return { evalIn, childFrame, inPage };
}

function inputTools(cdp) {
  const mouse = (type, x, y) => cdp('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
  const click = async (x, y) => {
    await mouse('mousePressed', x, y);
    await mouse('mouseReleased', x, y);
  };
  const pressKey = async (key, { shift = false } = {}) => {
    const keyEvent = {
      key,
      code: key,
      windowsVirtualKeyCode: KEY_CODES[key],
      ...(key === 'Enter' && { text: '\r' }),
      ...(shift && { modifiers: SHIFT }),
    };
    await cdp('Input.dispatchKeyEvent', { type: key === 'Enter' ? 'keyDown' : 'rawKeyDown', ...keyEvent });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...keyEvent });
  };
  const typeText = (text) => cdp('Input.insertText', { text });
  return { mouse, click, pressKey, typeText };
}

export function driverFor(tab, shots) {
  const { cdp } = tab;
  const frames = frameTools(tab);
  const shell = (expr) => frames.evalIn(null, `${SHELL_HELPERS} ${expr}`);
  const shot = async (name) => {
    const r = await cdp('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(shots, `${name}.png`), Buffer.from(r.result.data, 'base64'));
  };
  const navigate = async (url) => {
    await frames.evalIn(null, 'window.__stale = true; return 1');
    await cdp('Page.navigate', { url });
    await waitFor(() => shell(`return !window.__stale && !!q('.toolbar')`));
  };
  const commentMode = async () => {
    await shell(`tool('Comment').click(); return 1`);
    return waitFor(
      async () => (await frames.inPage(`return document.documentElement.dataset.fusenMode`)) === 'comment',
    );
  };
  const pointOn = (id, dx) =>
    frames.inPage(
      `const r = document.getElementById(${JSON.stringify(id)}).getBoundingClientRect(); return { x: r.left + ${dx}, y: r.top + 8 }`,
    );
  const input = inputTools(cdp);
  const typeIn = async (selector, text) => {
    await shell(`q(${JSON.stringify(selector)}).focus(); return 1`);
    await input.typeText(text);
  };
  const pickMode = async (label) => {
    await shell(`q('.pop .caret').click(); return 1`);
    await waitFor(() => shell(`return !!q('.splitmenu')`));
    await shell(
      `qa('.splitmenu [role=menuitemradio]').find((row) => row.querySelector('b').textContent === ${JSON.stringify(label)}).click(); return 1`,
    );
    return waitFor(() => shell(`return !q('.splitmenu')`));
  };
  const resize = ({ width = 1280, height = 800, mobile = false, scale = 2 } = {}) =>
    cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile });
  const start = async (size) => {
    await cdp('Runtime.enable');
    await cdp('Page.enable');
    await cdp('Log.enable');
    await cdp('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
    await resize(size);
  };
  return { ...tab, ...frames, ...input, shell, shot, navigate, resize, commentMode, pointOn, typeIn, pickMode, start };
}

export const testPage = ({ title, heading, version, lead, end, style = '', before = '', after = '' }) =>
  `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title><style>body{font:16px/1.6 system-ui;max-width:720px;margin:40px auto;padding:0 16px}${style}</style></head>
<body><h1 id="title">${heading} ${version}</h1><p id="lead">${lead}</p>
${before}<p id="end">${end}</p>
${after}</body></html>`;

export function finisher() {
  const stops = [];
  return {
    onFinish: (stop) => {
      stops.push(stop);
    },
    finish: () => {
      for (const stop of stops.splice(0)) {
        stop();
      }
    },
  };
}

export function listen({ bin, env, cwd, session, seconds, onFinish }) {
  const child = spawn(bin, ['hook', 'stop', '--agent', 'claude', '--session', session, '--timeout', `${seconds}s`], {
    env,
    cwd,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  onFinish(() => child.kill());
  const said = [];
  child.stdout.resume();
  child.stderr.on('data', (chunk) => {
    said.push(String(chunk));
  });
  return { child, said };
}

export const faces = (driver, { withInitials = false } = {}) =>
  driver.shell(
    `const button = q('.toolbar .faces'); return button ? button.getAttribute('aria-label') + ${withInitials ? `' / ' + button.textContent.trim()` : `''`} : ''`,
  );

export async function peopleRows(driver) {
  await driver.shell(`q('.toolbar .faces').click(); return 1`);
  const listed = await waitFor(() =>
    driver.shell(`return q('.plist') && qa('.plist .prow').map((row) => row.innerText.replace(/\\s+/g, ' ').trim())`),
  );
  await driver.pressKey('Escape');
  return listed ?? [];
}

export const changedTags = (driver) =>
  driver.inPage(`return [...document.querySelectorAll('[data-fusen-changed]')].map((e) => e.tagName).join()`);
