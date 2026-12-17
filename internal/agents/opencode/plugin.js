// Mirrored in internal/agents/pi/extension.ts (each is installed alone): change both together.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';

const FUSEN = '__FUSEN_EXECUTABLE__';
const AGENT = '__FUSEN_AGENT__';

async function passOn(stdout, stdin, deliver) {
  const lines = createInterface({ input: stdout })[Symbol.asyncIterator]();
  const first = await lines.next();
  if (first.done) {
    return null;
  }
  const text = JSON.parse(first.value).text;
  let reply = 'failed\n';
  try {
    await deliver(text);
    reply = 'ok\n';
  } finally {
    stdin.end(reply);
  }
  return text;
}

async function hearOnce(session, cwd, signal, deliver) {
  const child = spawn(FUSEN, ['hook', 'stop', '--agent', AGENT, '--session', session], { cwd, signal });
  child.stdin.on('error', () => {
    // the hook already ended: its exit code says how it went
  });
  let said = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    said += chunk;
  });
  const [[code], heard] = await Promise.all([once(child, 'close'), passOn(child.stdout, child.stdin, deliver)]);
  if (code !== 0) {
    throw new Error(`fusen refused to listen: ${said.trim().replace(/^fusen: /u, '')}`);
  }
  return heard;
}

const sessionIdOf = (event) => event.properties?.sessionID ?? event.properties?.info?.id;
const isBusyEvent = (event) => event.type === 'session.status' && event.properties?.status?.type === 'busy';

class Listeners {
  #client;
  #directory;
  #listening = new Map();
  #turns = new Map();

  constructor(client, directory) {
    this.#client = client;
    this.#directory = directory;
  }

  async #report(error) {
    try {
      await this.#client.app.log({ body: { service: 'fusen', level: 'error', message: String(error) } });
    } catch {
      // nowhere left to report to
    }
  }

  #prompt(sessionID, text) {
    const { session } = this.#client;
    const send = session.promptAsync ?? session.prompt;
    return send.call(session, { path: { id: sessionID }, body: { parts: [{ type: 'text', text }] } });
  }

  async #untilIdle(sessionID) {
    await this.#turns.get(sessionID)?.promise;
  }

  async #deliver(sessionID, text, signal) {
    await this.#untilIdle(sessionID);
    signal.throwIfAborted();
    await this.#prompt(sessionID, text);
  }

  async #listenUntilDone(sessionID, signal) {
    const deliver = (text) => this.#deliver(sessionID, text, signal);
    for (;;) {
      await this.#untilIdle(sessionID);
      if ((await hearOnce(sessionID, this.#directory, signal, deliver)) === null) {
        return;
      }
    }
  }

  async #listen(sessionID) {
    if (this.#listening.has(sessionID)) {
      return;
    }
    const controller = new AbortController();
    this.#listening.set(sessionID, controller);
    try {
      await this.#listenUntilDone(sessionID, controller.signal);
    } catch (error) {
      if (!controller.signal.aborted) {
        await this.#report(error);
      }
    } finally {
      if (this.#listening.get(sessionID) === controller) {
        this.#listening.delete(sessionID);
      }
    }
  }

  #endTurn(sessionID) {
    this.#turns.get(sessionID)?.resolve();
    this.#turns.delete(sessionID);
  }

  onEvent(event) {
    const sessionID = sessionIdOf(event);
    if (!sessionID) {
      return;
    }
    if (event.type === 'session.idle') {
      this.#endTurn(sessionID);
      void this.#listen(sessionID);
    } else if (isBusyEvent(event) && !this.#turns.has(sessionID)) {
      this.#turns.set(sessionID, Promise.withResolvers());
    } else if (event.type === 'session.deleted') {
      this.#listening.get(sessionID)?.abort();
      this.#listening.delete(sessionID);
      this.#endTurn(sessionID);
    }
  }
}

export const FusenPlugin = ({ client, directory }) => {
  const listeners = new Listeners(client, directory);
  return Promise.resolve({ event: ({ event }) => listeners.onEvent(event) });
};
