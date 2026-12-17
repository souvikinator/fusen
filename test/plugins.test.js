import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
  };
  for (const agent of ['opencode', 'pi']) {
    execFileSync(BIN, ['install', agent], { env, stdio: 'ignore' });
  }
  installed.opencode = path.join(tmp, 'config', 'opencode', 'plugins', 'fusen.js');
  installed.pi = path.join(tmp, 'pi', 'extensions', 'fusen.ts');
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

async function openPage(name) {
  const file = path.join(project, name);
  fs.writeFileSync(file, '<p>hello</p>');
  const { page } = await post('/api/pages', { file, cwd: project });
  return page.id;
}

const comment = (pageId, body) => post(`/api/pages/${pageId}/comments`, { body });
const ask = (pageId, body) => post(`/api/pages/${pageId}/comments`, { body, ask: true });
const done = (pageId) => post(`/api/pages/${pageId}/done`);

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

async function allDelivered(pageId) {
  const threads = await threadsOf(pageId);
  return threads.length > 0 && threads.every((thread) => thread.status === 'delivered' && !thread.handoffId);
}

async function isHandedOver(pageId) {
  const threads = await threadsOf(pageId);
  return threads.length > 0 && threads.every((thread) => thread.status === 'sent' && thread.handoffId);
}

async function openCode() {
  const { FusenPlugin } = await import(installed.opencode);
  const prompts = [];
  const client = {
    session: {
      prompt: (args) => {
        prompts.push(args);
        return Promise.resolve();
      },
    },
  };
  const plugin = await FusenPlugin({ client, directory: project });
  const event = (type, properties) => plugin.event({ event: { type, properties } });
  return { prompts, event };
}

async function isReleased(pageId) {
  const threads = await threadsOf(pageId);
  return threads.length > 0 && threads.every((thread) => thread.status === 'sent' && !thread.handoffId);
}

function fakePi() {
  const handlers = {};
  const sent = [];
  const notices = [];
  let isFailing = false;
  const pi = {
    on: (event, handler) => {
      handlers[event] = handler;
    },
    sendUserMessage: (text, options) => {
      if (isFailing) {
        return Promise.reject(new Error('Pi is shutting down'));
      }
      sent.push({ text, options });
      return Promise.resolve();
    },
  };
  const settle = (session) =>
    handlers.agent_settled(
      {},
      {
        cwd: project,
        sessionManager: { getSessionId: () => session },
        ui: {
          notify: (message) => {
            notices.push(message);
          },
        },
      },
    );
  return {
    pi,
    sent,
    notices,
    settle,
    shutdown: () => handlers.session_shutdown(),
    failPosting: (value) => {
      isFailing = value;
    },
  };
}

before(async () => {
  installPlugins();
  await fusen.start();
});
after(async () => {
  await fusen.stop();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('the Pi extension starts a turn when the agent is asked', async () => {
  const { default: extension } = await import(installed.pi);
  const fake = fakePi();
  extension(fake.pi);
  const pageId = await openPage('pi.html');
  fake.settle('pi-1');
  await ask(pageId, 'make it blue');
  assert.ok(await waitUntil(() => fake.sent.length === 1));
  assert.match(fake.sent[0].text, /make it blue/);
  assert.equal(fake.sent[0].options.deliverAs, 'followUp');
  assert.ok(await waitUntil(() => allDelivered(pageId)), 'the extension confirmed delivery');
  fake.settle('pi-1');
  await comment(pageId, 'nice, thanks');
  await sleep(200);
  assert.equal(fake.sent.length, 1, 'a plain comment is for people, not the agent');
  await ask(pageId, 'and bigger');
  assert.ok(await waitUntil(() => fake.sent.length === 2));
  fake.shutdown();
  await done(pageId);
});

test('the Pi extension reconnects after fusen restarts', { timeout: 30_000 }, async () => {
  const { default: extension } = await import(installed.pi);
  const fake = fakePi();
  extension(fake.pi);
  const pageId = await openPage('pi-restart.html');
  fake.settle('pi-2');
  await sleep(300);
  await fusen.stop();
  await fusen.start();
  await ask(pageId, 'still there after a restart');
  assert.ok(await waitUntil(() => fake.sent.length === 1, 10_000), 'the extension reconnects');
  assert.match(fake.sent[0].text, /still there after a restart/);
  fake.shutdown();
  await done(pageId);
});

test('the OpenCode plugin prompts the idle session', async () => {
  const { prompts, event } = await openCode();
  const pageId = await openPage('oc.html');
  event('session.idle', { sessionID: 'oc-1' });
  await ask(pageId, 'add a legend');
  assert.ok(await waitUntil(() => prompts.length === 1));
  assert.equal(prompts[0].path.id, 'oc-1');
  assert.match(prompts[0].body.parts[0].text, /add a legend/);
  assert.ok(await waitUntil(() => allDelivered(pageId)), 'the plugin confirmed delivery');
  event('session.deleted', { sessionID: 'oc-1' });
  await done(pageId);
});

test('the OpenCode plugin reconnects after fusen restarts', { timeout: 30_000 }, async () => {
  const { prompts, event } = await openCode();
  const pageId = await openPage('oc-restart.html');
  event('session.idle', { sessionID: 'oc-3' });
  assert.ok(await waitUntil(() => isListening(pageId)), 'the plugin is waiting on fusen');
  await fusen.stop();
  await fusen.start();
  await ask(pageId, 'still there after a restart');
  assert.ok(await waitUntil(() => prompts.length === 1, 10_000), 'the plugin reconnects');
  assert.match(prompts[0].body.parts[0].text, /still there after a restart/);
  event('session.deleted', { sessionID: 'oc-3' });
  await done(pageId);
});

test('the Pi extension tells the user when fusen refuses it', async () => {
  const { default: extension } = await import(installed.pi);
  const fake = fakePi();
  extension(fake.pi);
  const keyFile = path.join(home, 'key');
  const key = fs.readFileSync(keyFile, 'utf8');
  fs.writeFileSync(keyFile, 'not the key');
  try {
    fake.settle('pi-3');
    assert.ok(await waitUntil(() => fake.notices.length === 1));
    assert.match(fake.notices[0], /fusen refused to listen/);
  } finally {
    fs.writeFileSync(keyFile, key);
  }
  fake.shutdown();
});

test('the OpenCode plugin confirms comments only once it has posted them', async () => {
  const { prompts, event } = await openCode();
  const pageId = await openPage('oc-busy.html');
  event('session.idle', { sessionID: 'oc-2' });
  assert.ok(await waitUntil(() => isListening(pageId)), 'the plugin is waiting on fusen');
  event('session.status', { sessionID: 'oc-2', status: { type: 'busy' } });
  await ask(pageId, 'while you were busy');
  assert.ok(await waitUntil(() => isHandedOver(pageId)), 'fusen handed the comments over');
  await sleep(200);
  assert.equal(prompts.length, 0, 'a busy session takes no prompt');
  assert.equal(
    await allDelivered(pageId),
    false,
    'held comments are not confirmed: they would be lost if OpenCode quit',
  );
  await ask(pageId, 'and one more');
  await sleep(200);
  const threads = await threadsOf(pageId);
  const waiting = threads.filter((thread) => !thread.handoffId);
  assert.equal(waiting.length, 1, 'the later comment was not handed over mid-turn');

  event('session.idle', { sessionID: 'oc-2' });
  assert.ok(await waitUntil(() => allDelivered(pageId)), 'both confirmed once posted');
  const posted = prompts.map((prompt) => prompt.body.parts[0].text).join('\n');
  assert.equal(posted.match(/while you were busy/g)?.length, 1, 'posted once');
  assert.equal(posted.match(/and one more/g)?.length, 1, 'posted once');
  event('session.deleted', { sessionID: 'oc-2' });
  await done(pageId);
});

test('the Pi extension releases the comments when it cannot post them', async () => {
  const { default: extension } = await import(installed.pi);
  const fake = fakePi();
  extension(fake.pi);
  const pageId = await openPage('pi-failed.html');
  fake.failPosting(true);
  fake.settle('pi-4');
  await ask(pageId, 'too late for you');
  assert.ok(await waitUntil(() => fake.notices.length === 1), 'the user is told');
  assert.ok(await waitUntil(() => isReleased(pageId)), 'the comments were released, not confirmed');
  fake.failPosting(false);
  fake.settle('pi-4');
  assert.ok(await waitUntil(() => fake.sent.length === 1), 'the next listener gets them again');
  assert.match(fake.sent[0].text, /too late for you/);
  assert.ok(await waitUntil(() => allDelivered(pageId)));
  fake.shutdown();
  await done(pageId);
});
