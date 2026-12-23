// Chats with Claude Code as the Claude desktop app has them. The app's window can't be scripted, so this stands in for
// it: it runs the Claude Code that the app downloaded, starts it as the app does and talks to it in lines of JSON.
import { expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import readline from 'node:readline';
import { setTimeout as pause } from 'node:timers/promises';

// How long the app lets Claude Code end by itself, and then after a signal.
const ENDS_WITHIN = 2000;
const ENDS_WITHIN_SIGNAL = 5000;

const isTurnStart = (event) => event.type === 'system' && event.subtype === 'init';
const isTurnEnd = (event) => event.type === 'result';
const saidIn = ({ type, message }) =>
  type === 'assistant' ? message.content.filter((part) => part.type === 'text').map((part) => part.text) : [];

function startEngine({ command, cwd, env }) {
  const [program, ...args] = command;
  const child = spawn(program, args, { cwd, env });
  const events = [];
  const errors = [];
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    events.push(JSON.parse(line));
  });
  child.stderr.on('data', (chunk) => {
    errors.push(String(chunk));
  });
  const closed = once(child, 'close');
  const hasExited = () => child.exitCode !== null || child.signalCode !== null;
  const send = (message) => {
    child.stdin.write(`${JSON.stringify(message)}\n`);
  };
  const control = (request) => {
    send({ type: 'control_request', request_id: randomUUID(), request });
  };

  // What the app does with a chat it closes, or with all of them when it quits.
  const shutDown = async () => {
    if (hasExited()) {
      return;
    }
    child.stdin.end();
    await Promise.race([closed, pause(ENDS_WITHIN)]);
    if (!hasExited()) {
      child.kill('SIGTERM');
      await Promise.race([closed, pause(ENDS_WITHIN_SIGNAL)]);
    }
    if (!hasExited()) {
      child.kill('SIGKILL');
    }
    await closed;
  };

  control({ subtype: 'initialize' });
  return {
    pid: child.pid,
    events,
    prompt: (content) => send({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null }),
    interrupt: () => control({ subtype: 'interrupt' }),
    shutDown,
    log: () => [...events.map((event) => JSON.stringify(event)), ...errors].join('\n'),
  };
}

export function claudeAppChats(sandbox) {
  const engines = [];

  const open = ({ agent, command, env }) => {
    const start = (as) => {
      const engine = startEngine({ command: as, cwd: sandbox.project, env });
      engines.push(engine);
      return engine;
    };
    // The one whose chat the app shows. Starting a new chat leaves the others running.
    let shown = start(command);
    const own = [shown];
    const count = (isWanted) => shown.events.filter((event) => isWanted(event)).length;
    const happens = (isWanted, message, before = 0) =>
      expect.poll(() => count(isWanted), { message }).toBeGreaterThan(before);

    const isWorking = () => count(isTurnStart) > count(isTurnEnd);
    const ready = async () => {
      await happens(({ type }) => type === 'control_response', 'Claude Code answers the app');
      await expect.poll(isWorking, { message: 'the agent is waiting for a message' }).toBe(false);
    };
    const working = () => expect.poll(isWorking, { message: 'the agent is working' }).toBe(true);
    const type = (text) => {
      shown.prompt(text);
    };
    // Waits for the end of this turn, as the next one can follow at once.
    const stop = async () => {
      const ended = count(isTurnEnd);
      shown.interrupt();
      await happens(isTurnEnd, 'the agent stopped', ended);
    };
    const says = (text) =>
      happens((event) => saidIn(event).some((said) => said.includes(text)), `the agent says ${text}`);
    const compact = async () => {
      type('/compact');
      await happens(({ subtype }) => subtype === 'compact_boundary', 'the chat is compacted');
      await ready();
    };
    const startNew = async () => {
      shown = start(agent.command());
      own.push(shown);
      await ready();
    };
    const close = () => Promise.all(own.map((engine) => engine.shutDown()));

    return { pid: () => shown.pid, isWorking, ready, working, type, stop, says, compact, startNew, close, quit: close };
  };

  return {
    open,
    logs: () => engines.map((engine) => engine.log()),
    closeAll: () => Promise.all(engines.map((engine) => engine.shutDown())),
  };
}
