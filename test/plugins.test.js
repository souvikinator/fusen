import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { after, before, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const BIN = process.env.FUSEN_BIN ?? path.join(ROOT, 'dist', 'fusen');

const port = 20_000 + Math.floor(Math.random() * 20_000);
const created = fs.mkdtempSync(path.join(os.tmpdir(), 'fusen-plugins-'));
const tmp = fs.realpathSync(created);
const project = path.join(tmp, 'project');
fs.mkdirSync(project);
const base = `http://127.0.0.1:${port}`;
const home = path.join(tmp, 'home');
process.env.FUSEN_PORT = String(port);
process.env.FUSEN_GUEST_PORT = String(port + 1);
process.env.FUSEN_CONTENT_PORT = String(port + 2);
process.env.FUSEN_HOME = home;

const installed = {};

function installPlugins() {
  const agentHome = path.join(tmp, 'agent-home');
  const env = {
    ...process.env,
    HOME: agentHome,
    XDG_CONFIG_HOME: path.join(tmp, 'config'),
    PI_CODING_AGENT_DIR: path.join(tmp, 'pi'),
    HERMES_HOME: path.join(tmp, 'hermes'),
  };
  for (const agent of ['opencode', 'pi', 'omp', 'hermes']) {
    execFileSync(BIN, ['install', agent], { env, stdio: 'ignore' });
  }
  installed.opencode = path.join(tmp, 'config', 'opencode', 'plugins', 'fusen.js');
  installed.pi = path.join(tmp, 'pi', 'extensions', 'fusen.ts');
  installed.omp = path.join(agentHome, '.omp', 'agent', 'extensions', 'fusen.ts');
  installed.hermes = path.join(tmp, 'hermes', 'plugins', 'fusen-bridge', '__init__.py');
}

const WAIT_MS = 5000;

async function isUp() {
  try {
    const response = await fetch(`${base}/health`);
    return response.ok;
  } catch {
    return false;
  }
}

async function waitUntil(predicate, ms = WAIT_MS) {
  for (const deadline = Date.now() + ms; Date.now() < deadline;) {
    if (await predicate()) {
      return true;
    }
    await sleep(25);
  }
  return predicate();
}

class Fusen {
  #child = null;

  async start() {
    this.#child = spawn(BIN, ['serve'], {
      env: { ...process.env, FUSEN_NO_BROWSER: '1' },
      stdio: 'ignore',
    });
    assert.ok(await waitUntil(isUp), `fusen did not start from ${BIN}`);
  }

  async stop() {
    const exited = once(this.#child, 'exit');
    this.#child.kill('SIGTERM');
    await exited;
  }
}

const fusen = new Fusen();

async function post(route, body) {
  const key = fs.readFileSync(path.join(home, 'key'), 'utf8').trim();
  const response = await fetch(base + route, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-fusen': '1', 'x-fusen-key': key },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  assert.equal(response.status, 200, `POST ${route}`);
  return response.json();
}

async function openPage(name, session) {
  const file = path.join(project, name);
  fs.writeFileSync(file, '<p>hello</p>');
  const { page } = await post('/api/pages', { file, session });
  return page.id;
}

const comment = (pageId, body) => post(`/api/pages/${pageId}/comments`, { body });
const ask = (pageId, body) => post(`/api/pages/${pageId}/comments`, { body, ask: true });

// A session with no page left has nothing to wait for, so its listener stops.
async function removePage(pageId) {
  const response = await fetch(`${base}/api/pages/${pageId}`, { method: 'DELETE', headers: { 'x-fusen': '1' } });
  assert.equal(response.status, 200, `DELETE /api/pages/${pageId}`);
}

async function threadsOf(pageId) {
  const response = await fetch(`${base}/api/pages/${pageId}`);
  const { threads } = await response.json();
  return threads;
}

async function isListening(pageId) {
  const response = await fetch(`${base}/api/pages/${pageId}`);
  const { agent } = await response.json();
  return agent.state === 'listening';
}

async function agentOf(pageId) {
  const response = await fetch(`${base}/api/pages/${pageId}`);
  const { agent } = await response.json();
  return agent;
}

async function isWorking(pageId) {
  const agent = await agentOf(pageId);
  return agent.state === 'working';
}

// Ends the owner's turn the way an agent's own hook would when the plugin never hears of it.
const endTurnBehindThePlugin = (session, agent) =>
  post(`/api/turn-ended?${new URLSearchParams({ session, agent, owner: String(process.pid) })}`, {});

async function allDelivered(pageId) {
  const threads = await threadsOf(pageId);
  return threads.length > 0 && threads.every((thread) => thread.status === 'delivered' && !thread.handoffId);
}

const SOURCES = {
  opencode: path.join(ROOT, 'internal', 'agents', 'opencode', 'plugin.js'),
  pi: path.join(ROOT, 'internal', 'agents', 'pi', 'extension.ts'),
  omp: path.join(ROOT, 'internal', 'agents', 'pi', 'extension.ts'),
  hermes: path.join(ROOT, 'internal', 'agents', 'hermes', 'plugin.py'),
};

// Hermes' plugin is Python, so its host is a process: hermes-host.py loads the plugin and says what it does.
async function hermesHost(t, file, key = 'chat-key') {
  const child = spawn('python3', [path.join(ROOT, 'test', 'hermes-host.py'), file, key], {
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  t.after(() => child.kill());
  const said = createInterface({ input: child.stdout });
  const fake = { delivered: [], keys: [], notices: [], currentIds: [] };
  const { promise: ready, resolve } = Promise.withResolvers();
  said.on('line', (line) => {
    const { delivered, key: usedKey, notice, current } = JSON.parse(line);
    if (delivered !== undefined) {
      fake.delivered.push(delivered);
      fake.keys.push(usedKey);
    } else if (notice !== undefined) {
      fake.notices.push(notice);
    } else if (current === undefined) {
      resolve();
    } else {
      fake.currentIds.push(current);
    }
  });
  await ready;
  const tell = (call) => {
    child.stdin.write(`${JSON.stringify(call)}\n`);
  };
  return Object.assign(fake, {
    failDelivery: (failing) => tell({ failing }),
    startTurn: (session) => tell({ hook: 'pre_llm_call', session }),
    endTurn: (session) => tell({ hook: 'on_session_end', session }),
    remove: (session) => {
      tell({ hook: 'on_session_finalize', session });
      child.stdin.end();
    },
  });
}

// A fake agent host around an installed plugin: the same calls whichever agent it is.
async function host(t, agent, file) {
  if (agent === 'hermes') {
    return hermesHost(t, file);
  }
  const fake = await inProcessHost(agent, file);
  const sessions = new Set();
  t.after(() => Promise.all([...sessions].map((session) => fake.remove(session))));
  return {
    ...fake,
    startTurn: (session) => {
      sessions.add(session);
      return fake.startTurn(session);
    },
  };
}

async function inProcessHost(agent, file) {
  const delivered = [];
  const notices = [];
  let isFailing = false;
  const deliver = (text) => {
    if (isFailing) {
      return Promise.reject(new Error('the agent is shutting down'));
    }
    delivered.push(text);
    return Promise.resolve();
  };
  // OpenCode's client returns what OpenCode refused with; it doesn't throw.
  const promptAsync = async (args) => {
    try {
      await deliver(args.body.parts[0].text);
      return {};
    } catch (error) {
      return { error: { data: { message: error.message } } };
    }
  };
  const common = {
    delivered,
    notices,
    failDelivery: (value) => {
      isFailing = value;
    },
  };
  if (agent === 'opencode') {
    const { FusenPlugin } = await import(file);
    const client = {
      app: {
        log: ({ body }) => {
          notices.push(body.message);
          return Promise.resolve();
        },
      },
      session: { promptAsync },
    };
    const plugin = await FusenPlugin({ client });
    const event = (type, properties) => plugin.event({ event: { type, properties } });
    return {
      ...common,
      startTurn: (session) => event('session.status', { sessionID: session, status: { type: 'busy' } }),
      endTurn: (session) => event('session.idle', { sessionID: session }),
      remove: (session) => event('session.deleted', { sessionID: session }),
    };
  }
  const { default: extension } = await import(file);
  const handlers = {};
  extension({
    on: (event, handler) => {
      handlers[event] = handler;
    },
    sendUserMessage: (text, options) => {
      assert.equal(options.deliverAs, 'followUp');
      return deliver(text);
    },
  });
  // Like Pi's, a context is unusable once its session is replaced, reloaded or shut down: every read throws.
  const context = (session) => {
    let isStale = false;
    const live = (value) => {
      if (isStale) {
        throw new Error('This extension ctx is stale after session replacement or reload.');
      }
      return value;
    };
    const ui = {
      notify: (message) => {
        notices.push(message);
      },
    };
    return {
      get sessionManager() {
        return live({ getSessionId: () => session });
      },
      get ui() {
        return live(ui);
      },
      goStale: () => {
        isStale = true;
      },
    };
  };
  return {
    ...common,
    startTurn: (session) => handlers.agent_start({}, context(session)),
    endTurn: (session) => handlers.agent_end({}, context(session)),
    // A headless run: Pi fires both events, then shuts the session down before anything is awaited.
    endTurnHeadless: (session) => {
      const ended = context(session);
      handlers.agent_end({}, ended);
      handlers.agent_settled({}, ended);
      ended.goStale();
    },
    remove: () => handlers.session_shutdown(),
    startNewChat: () => handlers.session_switch({}, context('next')),
  };
}

const installedFiles = () => installed;

async function isAskDelivered(pageId) {
  const threads = await threadsOf(pageId);
  return threads.some((thread) => thread.status === 'delivered' && !thread.handoffId);
}

// The listener took the comments and waits for the plugin's answer.
async function isHandedOver(pageId) {
  const threads = await threadsOf(pageId);
  return threads.some((thread) => thread.handoffId);
}

async function isReleased(pageId) {
  const threads = await threadsOf(pageId);
  return threads.length > 0 && threads.every((thread) => thread.status === 'sent' && !thread.handoffId);
}

before(async () => {
  installPlugins();
  await fusen.start();
});
after(async () => {
  await fusen.stop();
  fs.rmSync(tmp, { recursive: true, force: true });
});

for (const agent of ['opencode', 'pi', 'omp', 'hermes']) {
  test(`the ${agent} plugin signals a turn, listens through it and hands comments over after it ends`, async (t) => {
    const fake = await host(t, agent, installedFiles()[agent]);
    const session = `${agent}-turn`;
    const pageId = await openPage(`${agent}-turn.html`, session);
    fake.startTurn(session);
    assert.ok(await waitUntil(() => isWorking(pageId)), 'the turn shows as working before any comment');
    const { name } = await agentOf(pageId);
    assert.equal(name, agent);
    await comment(pageId, 'nice, thanks');
    await ask(pageId, 'sent mid turn');
    assert.equal(fake.delivered.length, 0, 'nothing is handed over mid turn');
    assert.ok(await isWorking(pageId), 'listening does not end the turn');

    fake.endTurn(session);
    assert.ok(await waitUntil(() => fake.delivered.length === 1), 'handed over once the turn ended');
    assert.match(fake.delivered[0], /sent mid turn/);
    assert.doesNotMatch(fake.delivered[0], /nice, thanks/, 'a plain comment is for people, not the agent');
    assert.ok(await waitUntil(() => isAskDelivered(pageId)), 'the plugin confirmed delivery');
    fake.remove(session);
    await removePage(pageId);
  });

  test(`the ${agent} plugin reconnects after fusen restarts`, { timeout: 30_000 }, async (t) => {
    const fake = await host(t, agent, installedFiles()[agent]);
    const session = `${agent}-restart`;
    const pageId = await openPage(`${agent}-restart.html`, session);
    fake.startTurn(session);
    assert.ok(await waitUntil(() => isWorking(pageId)));
    fake.endTurn(session);
    assert.ok(await waitUntil(() => isListening(pageId)), 'the plugin is waiting on fusen');
    await fusen.stop();
    await fusen.start();
    await ask(pageId, 'still there after a restart');
    assert.ok(await waitUntil(() => fake.delivered.length === 1, 10_000), 'the plugin reconnects');
    assert.match(fake.delivered[0], /still there after a restart/);
    fake.remove(session);
    await removePage(pageId);
  });

  test(`the ${agent} plugin releases the comments when it cannot post them`, async (t) => {
    const fake = await host(t, agent, installedFiles()[agent]);
    const session = `${agent}-failed`;
    const pageId = await openPage(`${agent}-failed.html`, session);
    fake.failDelivery(true);
    fake.startTurn(session);
    assert.ok(await waitUntil(() => isWorking(pageId)));
    await ask(pageId, 'too late for you');
    fake.endTurn(session);
    assert.ok(await waitUntil(() => fake.notices.length === 1), 'the user is told');
    assert.ok(await waitUntil(() => isReleased(pageId)), 'the comments were released, not confirmed');

    fake.failDelivery(false);
    fake.startTurn(session);
    assert.ok(await waitUntil(() => isWorking(pageId)));
    fake.endTurn(session);
    assert.ok(await waitUntil(() => fake.delivered.length === 1), 'the next listener gets them again');
    assert.match(fake.delivered[0], /too late for you/);
    assert.ok(await waitUntil(() => allDelivered(pageId)));
    fake.remove(session);
    await removePage(pageId);
  });
}

for (const agent of ['pi', 'omp']) {
  test(`the ${agent} plugin has a listener from the turn start, and hands over only once it hears the turn end`, async (t) => {
    const fake = await host(t, agent, installedFiles()[agent]);
    const session = `${agent}-cut`;
    const pageId = await openPage(`${agent}-cut.html`, session);
    fake.startTurn(session);
    assert.ok(await waitUntil(() => isWorking(pageId)));
    await ask(pageId, 'after the error');

    await endTurnBehindThePlugin(session, agent);
    assert.ok(await waitUntil(() => isHandedOver(pageId)), 'the server handed the comments to the listener');
    assert.equal(fake.delivered.length, 0, 'the turn is still running as far as the plugin knows');
    fake.endTurn(session);
    assert.ok(await waitUntil(() => fake.delivered.length === 1), 'the listener from the turn start hands them over');
    fake.remove(session);
    await removePage(pageId);
  });
}

for (const agent of ['pi', 'omp']) {
  test(`the ${agent} plugin reads nothing from Pi's context once the turn's events returned`, async (t) => {
    const { file, lines, pids } = stubbed(agent);
    const fake = await host(t, agent, file);
    const rejections = [];
    const onRejection = (reason) => {
      rejections.push(reason);
    };
    process.on('unhandledRejection', onRejection);
    try {
      fake.startTurn('s1');
      assert.ok(await waitUntil(() => pids('listen').length === 1));
      process.kill(pids('listen')[0], 'SIGUSR1');
      assert.ok(await waitUntil(() => lines().includes('listening s1')));
      fake.endTurnHeadless('s1');
      const turnEnded = () => lines().filter((line) => line.startsWith('turn-ended s1')).length;
      assert.ok(await waitUntil(() => turnEnded() === 2), 'both turn-ended reached fusen');
      assert.deepEqual(rejections, []);
      assert.deepEqual(fake.notices, []);
    } finally {
      process.off('unhandledRejection', onRejection);
      fake.remove('s1');
    }
  });
}

test('the OpenCode plugin gives shell commands the session id, and leaves plain terminals alone', async () => {
  const { FusenPlugin } = await import(installedFiles().opencode);
  const plugin = await FusenPlugin({ client: {} });
  const inSession = { env: { PATH: '/bin' } };
  await plugin['shell.env']({ cwd: project, sessionID: 'oc-shell' }, inSession);
  assert.deepEqual(inSession.env, { PATH: '/bin', FUSEN_SESSION: 'oc-shell' });
  const plainTerminal = { env: { PATH: '/bin' } };
  await plugin['shell.env']({ cwd: project }, plainTerminal);
  assert.deepEqual(plainTerminal.env, { PATH: '/bin' });
});

test('the Hermes plugin starts a turn in the chat the comments are for', async (t) => {
  const { file, lines, pids } = stubbed('hermes');
  const fake = await hermesHost(t, file, 'agent:main:desk');
  fake.startTurn('s1');
  assert.ok(await waitUntil(() => pids('listen').length === 1));
  fake.endTurn('s1');
  process.kill(pids('listen')[0], 'SIGUSR1');
  process.kill(pids('listen')[0], 'SIGUSR2');
  assert.ok(await waitUntil(() => lines().includes('answered ok')));
  assert.deepEqual(fake.keys, ['agent:main:desk']);
  assert.deepEqual(fake.currentIds, [], 'Hermes keeps the session id of a chat with a key right');
});

test("the Hermes plugin gives a terminal chat's commands its own session id at every turn", async (t) => {
  const { file, lines, pids } = stubbed('hermes');
  const fake = await hermesHost(t, file, '');
  fake.startTurn('s1');
  assert.ok(await waitUntil(() => pids('listen').length === 1));
  fake.endTurn('s1');
  process.kill(pids('listen')[0], 'SIGUSR1');
  process.kill(pids('listen')[0], 'SIGUSR2');
  assert.ok(await waitUntil(() => lines().includes('answered ok')));
  assert.deepEqual(fake.keys, [null], 'the message goes to the one chat of that process');
  fake.startTurn('s1');
  assert.ok(await waitUntil(() => fake.currentIds.length === 2));
  assert.deepEqual(fake.currentIds, ['s1', 's1']);
});

test('the Pi extension tells the user when fusen refuses it', async (t) => {
  const fake = await host(t, 'pi', installed.pi);
  const keyFile = path.join(home, 'key');
  const key = fs.readFileSync(keyFile, 'utf8');
  fs.writeFileSync(keyFile, 'not the key');
  try {
    fake.startTurn('pi-refused');
    assert.ok(await waitUntil(() => fake.notices.length > 0));
    assert.match(fake.notices[0], /fusen refused to listen/);
  } finally {
    fs.writeFileSync(keyFile, key);
  }
});

// A stand-in for fusen that logs what the plugin runs, and says it is listening, or hands over comments,
// only when the test signals it: SIGUSR1 for "listening", SIGUSR2 for comments.
const STUB = String.raw`#!${process.execPath}
const fs = require('node:fs');
const [, , , event, , , , session] = process.argv;
const log = (line) => fs.appendFileSync(process.env.STUB_LOG, line + '\n');
if (event === 'listen' && process.env.STUB_LISTENER !== 'closes') {
  process.on('SIGUSR1', () => {
    log('listening ' + session);
    process.stdout.write('{"listening":true}\n');
  });
  process.on('SIGUSR2', () => {
    process.stdout.write('{"text":"comments"}\n');
    log('handed over ' + session);
  });
  process.stdin.on('data', (chunk) => {
    log('answered ' + chunk.toString().trim());
    process.exit(0);
  });
  process.stdin.on('end', () => process.exit(0));
}
log(event + ' ' + session + ' ' + process.pid);
`;

function stubbed(agent) {
  const stub = path.join(tmp, 'stub.cjs');
  fs.writeFileSync(stub, STUB, { mode: 0o755 });
  const source = fs
    .readFileSync(SOURCES[agent], 'utf8')
    .replace("'__FUSEN_EXECUTABLE__'", () => JSON.stringify(stub))
    .replace("'__FUSEN_AGENT__'", () => JSON.stringify(agent));
  const file = path.join(tmp, `stubbed-${agent}-${Math.random().toString(36).slice(2)}${path.extname(SOURCES[agent])}`);
  fs.writeFileSync(file, source);
  const log = path.join(tmp, `stub-${agent}-${Math.random().toString(36).slice(2)}.log`);
  fs.writeFileSync(log, '');
  process.env.STUB_LOG = log;
  const lines = () => fs.readFileSync(log, 'utf8').split('\n').filter(Boolean);
  const pids = (event) =>
    lines()
      .filter((line) => line.startsWith(`${event} `))
      .map((line) => Number(line.split(' ', 3)[2]));
  return { file, lines, pids };
}

const isAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    assert.equal(error.code, 'ESRCH');
    return false;
  }
};

for (const agent of ['opencode', 'pi', 'omp', 'hermes']) {
  test(`the ${agent} plugin runs turn-ended only after its listener said it is listening`, async (t) => {
    const { file, lines, pids } = stubbed(agent);
    const fake = await host(t, agent, file);
    fake.startTurn('s1');
    assert.ok(await waitUntil(() => pids('listen').length === 1), 'a turn start spawns hook listen');
    fake.endTurn('s1');
    process.kill(pids('listen')[0], 'SIGUSR1');
    assert.ok(await waitUntil(() => lines().some((line) => line.startsWith('turn-ended s1'))));
    const events = lines().map((line) => line.split(' ', 1)[0]);
    assert.deepEqual(events, ['listen', 'listening', 'turn-ended']);
  });

  test(`the ${agent} plugin tells fusen about back-to-back turns in the order they happened`, async (t) => {
    const { file, lines, pids } = stubbed(agent);
    const fake = await host(t, agent, file);
    fake.startTurn('s1');
    assert.ok(await waitUntil(() => pids('listen').length === 1));
    fake.endTurn('s1');
    fake.startTurn('s1');
    process.kill(pids('listen')[0], 'SIGUSR1');
    assert.ok(await waitUntil(() => pids('listen').length === 2), 'the next turn gets its listener');
    const events = lines().map((line) => line.split(' ', 1)[0]);
    assert.deepEqual(events, ['listen', 'listening', 'turn-ended', 'listen'], 'the end reaches fusen first');
  });

  test(`the ${agent} plugin runs turn-ended when its listener closed without saying it is listening`, async (t) => {
    process.env.STUB_LISTENER = 'closes';
    try {
      const { file, lines } = stubbed(agent);
      const fake = await host(t, agent, file);
      fake.startTurn('s1');
      fake.endTurn('s1');
      assert.ok(await waitUntil(() => lines().some((line) => line.startsWith('turn-ended s1'))));
    } finally {
      delete process.env.STUB_LISTENER;
    }
  });

  test(`the ${agent} plugin delivers the listener's comments and answers ok, or failed`, async (t) => {
    const { file, lines, pids } = stubbed(agent);
    const fake = await host(t, agent, file);
    fake.startTurn('s1');
    assert.ok(await waitUntil(() => pids('listen').length === 1));
    fake.endTurn('s1');
    process.kill(pids('listen')[0], 'SIGUSR1');
    process.kill(pids('listen')[0], 'SIGUSR2');
    assert.ok(await waitUntil(() => lines().includes('answered ok')));
    assert.deepEqual(fake.delivered, ['comments']);

    fake.failDelivery(true);
    fake.startTurn('s1');
    assert.ok(await waitUntil(() => pids('listen').length === 2));
    fake.endTurn('s1');
    process.kill(pids('listen')[1], 'SIGUSR1');
    process.kill(pids('listen')[1], 'SIGUSR2');
    assert.ok(await waitUntil(() => lines().includes('answered failed')));
    assert.ok(await waitUntil(() => fake.notices.length === 1), 'the user is told');
  });

  test(`the ${agent} plugin holds a hand-over made mid turn until the turn ends`, async (t) => {
    const { file, lines, pids } = stubbed(agent);
    const fake = await host(t, agent, file);
    fake.startTurn('s1');
    assert.ok(await waitUntil(() => pids('listen').length === 1));
    process.kill(pids('listen')[0], 'SIGUSR1');
    process.kill(pids('listen')[0], 'SIGUSR2');
    assert.ok(await waitUntil(() => lines().includes('handed over s1')));
    assert.deepEqual(fake.delivered, [], 'nothing is posted while the turn runs');

    fake.endTurn('s1');
    assert.ok(await waitUntil(() => lines().includes('answered ok')));
    assert.deepEqual(fake.delivered, ['comments']);
  });

  test(`the ${agent} plugin does not kill a listener when a newer turn starts, only on shutdown`, async (t) => {
    const { file, pids } = stubbed(agent);
    const fake = await host(t, agent, file);
    fake.startTurn('s1');
    assert.ok(await waitUntil(() => pids('listen').length === 1));
    process.kill(pids('listen')[0], 'SIGUSR1');
    fake.endTurn('s1');
    fake.startTurn('s1');
    assert.ok(await waitUntil(() => pids('listen').length === 2), 'every turn starts its own listener');
    const [first, second] = pids('listen');
    assert.ok(isAlive(first), 'the earlier listener may be finishing a hand-over');
    assert.ok(isAlive(second));

    fake.remove('s1');
    assert.ok(await waitUntil(() => !isAlive(first) && !isAlive(second)), 'shutdown ends both');
  });
}

test('the oh-my-pi extension stops listening for a chat once a new one takes its window', async (t) => {
  const { file, pids } = stubbed('omp');
  const fake = await host(t, 'omp', file);
  fake.startTurn('s1');
  assert.ok(await waitUntil(() => pids('listen').length === 1));
  const [listener] = pids('listen');
  process.kill(listener, 'SIGUSR1');
  fake.endTurn('s1');
  assert.ok(await waitUntil(() => pids('turn-ended').length === 1));
  assert.ok(isAlive(listener));

  fake.startNewChat();

  assert.ok(await waitUntil(() => !isAlive(listener)), 'the old chat has nobody to answer it');
  fake.startTurn('next');
  assert.ok(await waitUntil(() => pids('listen').length === 2), 'the new chat gets a listener of its own');
});
