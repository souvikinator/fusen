// Chats with Codex as the ChatGPT desktop app has them. The app's window would open on your screen, so this stands in
// for it: it runs the app-server that the app brings along, starts it as the app does and talks to it in lines of JSON.
import { expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import readline from 'node:readline';

function startServer({ command, cwd, env }) {
  const [program, ...args] = command;
  const child = spawn(program, args, { cwd, env });
  const messages = [];
  const errors = [];
  const waiting = new Map();
  let requests = 0;
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    const message = JSON.parse(line);
    messages.push(message);
    if (message.method === undefined) {
      waiting.get(message.id)(message);
    }
  });
  child.stderr.on('data', (chunk) => {
    errors.push(String(chunk));
  });
  const closed = once(child, 'close');
  const send = (message) => {
    child.stdin.write(`${JSON.stringify(message)}\n`);
  };
  const request = async (method, params) => {
    const id = ++requests;
    const answered = new Promise((resolve) => {
      waiting.set(id, resolve);
    });
    send({ id, method, params });
    const { result, error } = await answered;
    if (error) {
      throw new Error(`${method}: ${error.message}`);
    }
    return result;
  };
  const hasExited = () => child.exitCode !== null || child.signalCode !== null;
  const stop = async () => {
    if (!hasExited()) {
      child.kill('SIGTERM');
    }
    await closed;
  };
  const greet = async () => {
    const clientInfo = { name: 'e2e', title: 'e2e', version: '1' };
    await request('initialize', { clientInfo, capabilities: { experimentalApi: true } });
    send({ method: 'initialized' });
  };
  const log = () => [...messages.map((message) => JSON.stringify(message)), ...errors].join('\n');
  return { pid: child.pid, messages, greeted: greet(), request, hasExited, stop, log };
}

export function codexAppChats(sandbox) {
  const servers = [];
  const cwd = sandbox.project;

  // One server runs all of the app's chats. The first chat after the app was quit starts another.
  const serverFor = ({ command, env }) => {
    const running = servers.find((server) => !server.hasExited());
    if (running) {
      return running;
    }
    const server = startServer({ command, cwd, env });
    servers.push(server);
    return server;
  };

  const open = ({ command, env, session }) => {
    const server = serverFor({ command, env });
    const start = async (method, params) => {
      await server.greeted;
      const { thread } = await server.request(method, params);
      return thread.id;
    };
    let threadId;
    const opened = async (starting) => {
      threadId = await starting;
    };
    let opening = opened(session ? start('thread/resume', { threadId: session }) : start('thread/start', { cwd }));

    const news = (method) =>
      server.messages.filter((message) => message.method === method && message.params.threadId === threadId);
    const items = (type) => news('item/completed').filter(({ params }) => params.item.type === type);
    const isWorking = () => news('turn/started').length > news('turn/completed').length;
    const atRest = () => expect.poll(isWorking, { message: 'the agent is waiting for a message' }).toBe(false);
    const ready = async () => {
      await opening;
      await atRest();
    };
    const working = () => expect.poll(isWorking, { message: 'the agent is working' }).toBe(true);
    const type = (text) => server.request('turn/start', { threadId, input: [{ type: 'text', text }] });
    const stop = async () => {
      const ended = news('turn/completed').length;
      const { turn } = news('turn/started').at(-1).params;
      await server.request('turn/interrupt', { threadId, turnId: turn.id });
      await expect.poll(() => news('turn/completed').length, { message: 'the agent stopped' }).toBeGreaterThan(ended);
    };
    const says = (text) =>
      expect
        .poll(() => items('agentMessage').some(({ params }) => params.item.text.includes(text)), {
          message: `the agent says ${text}`,
        })
        .toBe(true);
    const fails = (reason, times = 1) =>
      expect
        .poll(() => news('error').filter(({ params }) => params.error.message.includes(reason)).length, {
          message: `the agent fails with ${reason}`,
        })
        .toBe(times);
    const compact = async () => {
      await server.request('thread/compact/start', { threadId });
      await expect.poll(() => items('contextCompaction').length, { message: 'the chat is compacted' }).toBe(1);
      await atRest();
    };
    const startNew = () => {
      opening = opened(start('thread/start', { cwd }));
      return ready();
    };
    const quit = () => server.stop();

    return {
      pid: () => server.pid,
      isWorking,
      ready,
      working,
      type,
      stop,
      says,
      fails,
      compact,
      startNew,
      close: quit,
      quit,
    };
  };

  return {
    open,
    logs: () => servers.map((server) => server.log()),
    closeAll: () => Promise.all(servers.map((server) => server.stop())),
  };
}
