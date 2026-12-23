// Chats with Hermes as its desktop app has them. The app's window would open on your screen, so this stands in for it:
// it has the installed Hermes start its gateway, as the app does, and talks to that over the same web socket.
import { expect } from '@playwright/test';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { json } from 'node:stream/consumers';
import { promisify } from 'node:util';

const run = promisify(execFile);

// Too long a path for a socket is written to a file, and the socket is somewhere shorter.
function controlSocket(home) {
  const pointer = path.join(home, 'gateway.sock.path');
  return fs.existsSync(pointer) ? fs.readFileSync(pointer, 'utf8').trim() : path.join(home, 'gateway.sock');
}

// Good for one connection. The gateway only gives one to a process of the same user.
async function ticketFor({ profile_id, instance_id, control_home }) {
  const socket = net.createConnection(controlSocket(control_home ?? profile_id));
  const params = { profile_id, instance_id, purpose: 'interactive', scope: 'host' };
  socket.write(`${JSON.stringify({ protocol: 1, id: 1, verb: 'session-ticket', params })}\n`);
  // One line of JSON, and nothing after it.
  const { ok, error, result } = await json(socket);
  if (!ok) {
    throw new Error(`no ticket for the gateway: ${error}`);
  }
  return result.ticket;
}

function connect({ command, env, cwd }) {
  const [program, ...args] = command;
  const messages = [];
  const waiting = new Map();
  let requests = 0;
  let gateway;
  let socket;
  const receive = ({ data }) => {
    const message = JSON.parse(data);
    messages.push(message);
    waiting.get(message.id)?.(message);
  };
  const dial = async () => {
    const { stdout } = await run(program, args, { env, cwd });
    const { state, reason_code, endpoint } = JSON.parse(stdout);
    if (state !== 'ready') {
      throw new Error(`the gateway is ${state}: ${reason_code}`);
    }
    gateway = endpoint;
    const ticket = await ticketFor(endpoint);
    // The gateway reads the ticket from the protocols a client offers.
    socket = new WebSocket(`${endpoint.api_origin.replace('http', 'ws')}/api/ws`, [
      'hermes-gateway-v1',
      `hermes-gateway-ticket.${ticket}`,
    ]);
    socket.addEventListener('message', receive);
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve);
      socket.addEventListener('error', () => reject(new Error('the gateway refused the connection')));
    });
  };
  const connected = dial();
  const request = async (method, params) => {
    await connected;
    const id = ++requests;
    const answered = new Promise((resolve) => {
      waiting.set(id, resolve);
    });
    socket.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    const { result, error } = await answered;
    if (error) {
      throw new Error(`${method}: ${error.message}`);
    }
    return result;
  };
  const hangUp = async () => {
    await connected;
    if (socket.readyState === WebSocket.CLOSED) {
      return;
    }
    const closed = new Promise((resolve) => {
      socket.addEventListener('close', resolve);
    });
    socket.close();
    await closed;
  };
  const log = () => messages.map((message) => JSON.stringify(message)).join('\n');
  return { pid: () => gateway.pid, messages, request, hangUp, log };
}

export function hermesAppChats(sandbox) {
  const connections = [];
  const cwd = sandbox.project;

  const open = ({ command, env, session }) => {
    const connection = connect({ command, env, cwd });
    connections.push(connection);
    let id;
    let atOpening;
    const opened = async (method, params) => {
      atOpening = await connection.request(method, params);
      id = atOpening.session_id;
    };
    const create = () => opened('session.create', { request_id: randomUUID(), source: 'gui', cwd, cwd_explicit: true });
    const resume = () => opened('session.resume', { session_id: session, source: 'desktop', omit_messages: true });
    let opening = session ? resume() : create();

    const events = (type) =>
      connection.messages
        .filter(({ method, params }) => method === 'event' && params.type === type && params.session_id === id)
        .map(({ params }) => params.payload);
    const isWorking = () => events('message.start').length > events('message.complete').length;
    const atRest = () => expect.poll(isWorking, { message: 'the agent is waiting for a message' }).toBe(false);
    const ready = async () => {
      await opening;
      await atRest();
    };
    const working = () => expect.poll(isWorking, { message: 'the agent is working' }).toBe(true);
    const type = (text) => connection.request('prompt.submit', { session_id: id, submission_id: randomUUID(), text });
    // The gateway refuses to stop or change a chat for a client that doesn't know its latest state.
    const latest = () => events('session.info').findLast(({ revision }) => revision !== undefined) ?? atOpening;
    const stop = async () => {
      const { execution_generation } = latest();
      // As the Stop button does it: what waits in Hermes' own queue then waits for the next message.
      await connection.request('session.interrupt', { session_id: id, execution_generation, hold_queue: true });
      await expect.poll(isWorking, { message: 'the agent stopped' }).toBe(false);
    };
    const says = (text) =>
      expect
        .poll(() => events('message.complete').some((turn) => JSON.stringify(turn).includes(text)), {
          message: `the agent says ${text}`,
        })
        .toBe(true);
    const compact = async () => {
      const { revision, execution_generation } = latest();
      await connection.request('session.mutate', {
        session_id: id,
        request_id: randomUUID(),
        expected_revision: revision,
        expected_generation: execution_generation,
        operation: 'compress',
        payload: {},
      });
      await atRest();
    };
    const startNew = () => {
      opening = create();
      return ready();
    };

    return {
      pid: connection.pid,
      isWorking,
      ready,
      working,
      type,
      stop,
      says,
      compact,
      startNew,
      // The gateway stays when the app is gone, and so do its chats.
      close: connection.hangUp,
      quit: connection.hangUp,
    };
  };

  return {
    open,
    logs: () => connections.map((connection) => connection.log()),
    closeAll: () => Promise.all(connections.map((connection) => connection.hangUp())),
  };
}
