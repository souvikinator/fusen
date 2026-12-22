// Mirrored in internal/agents/opencode/plugin.js (each is installed alone): change both together.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import type { Readable, Writable } from 'node:stream';
import { createInterface } from 'node:readline';

interface PiContext {
  sessionManager: { getSessionId(): string };
  ui?: { notify(message: string, level: 'error'): void };
}

// What a handler needs from Pi's context, read at once: Pi makes a context unusable when its session is
// replaced, reloaded or shut down, and every read then throws. The ui object stays usable.
interface Turn {
  session: string;
  ui: PiContext['ui'];
}

function turnOf(context: PiContext): Turn {
  return { session: context.sessionManager.getSessionId(), ui: context.ui };
}

interface PiExtensionApi {
  on(
    event: 'agent_start' | 'agent_settled' | 'agent_end' | 'session_switch' | 'session_shutdown',
    handler: (event: unknown, context: PiContext) => void,
  ): void;
  sendUserMessage(text: string, options?: { deliverAs?: 'steer' | 'followUp' }): Promise<void>;
}

const FUSEN = '__FUSEN_EXECUTABLE__';
const AGENT = '__FUSEN_AGENT__';

async function answer(stdin: Writable, text: string, deliver: (text: string) => Promise<void>): Promise<void> {
  let reply = 'failed\n';
  try {
    await deliver(text);
    reply = 'ok\n';
  } finally {
    stdin.end(reply);
  }
}

// The listener prints {"listening":true} once it has marked the turn started, then {"text":…} when
// comments arrive.
async function readLines(
  stdout: Readable,
  stdin: Writable,
  deliver: (text: string) => Promise<void>,
  onListening: () => void,
): Promise<void> {
  const lines = createInterface({ input: stdout });
  for await (const line of lines) {
    const message = JSON.parse(line) as { listening?: boolean; text: string };
    if (message.listening) {
      onListening();
    } else {
      await answer(stdin, message.text, deliver);
    }
  }
}

interface Listener {
  session: string;
  signal: AbortSignal;
}

async function hear(
  { session, signal }: Listener,
  deliver: (text: string) => Promise<void>,
  onListening: () => void,
): Promise<void> {
  const child = spawn(FUSEN, ['hook', 'listen', '--agent', AGENT, '--session', session], { signal });
  child.stdin.on('error', () => {
    // the hook already ended: its exit code says how it went
  });
  let said = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => {
    said += chunk;
  });
  const closed = once(child, 'close') as Promise<[number | null]>;
  const [[code]] = await Promise.all([closed, readLines(child.stdout, child.stdin, deliver, onListening)]);
  if (code !== 0) {
    throw new Error(`fusen refused to listen: ${said.trim().replace(/^fusen: /u, '')}`);
  }
}

// Tells fusen the turn ended, so the page stops showing the agent working, and comments can go out.
async function tellTurnEnded(session: string): Promise<void> {
  const child = spawn(FUSEN, ['hook', 'turn-ended', '--agent', AGENT, '--session', session], {
    stdio: 'ignore',
  });
  const [code] = (await once(child, 'close')) as [number | null];
  if (code !== 0) {
    throw new Error(`fusen hook turn-ended failed with exit code ${String(code)}`);
  }
}

async function after(earlier: Promise<void> | undefined, tell: () => Promise<void>): Promise<void> {
  await earlier;
  await tell();
}

// The turn each session's agent is in, as a promise that settles when the turn ends.
class Turns {
  readonly #running = new Map<string, PromiseWithResolvers<void>>();

  begin(session: string): void {
    if (this.#running.has(session)) {
      return;
    }
    this.#running.set(session, Promise.withResolvers());
  }

  async untilEnd(session: string): Promise<void> {
    await this.#running.get(session)?.promise;
  }

  end(session: string): void {
    this.#running.get(session)?.resolve();
    this.#running.delete(session);
  }

  endAll(): void {
    for (const turn of this.#running.values()) {
      turn.resolve();
    }
    this.#running.clear();
  }
}

export default function fusen(pi: PiExtensionApi): void {
  // Per session: the abort controller of its listeners, the turn the agent is in, and the last
  // thing told to fusen, so fusen hears each turn's start and end in the order they happened.
  const aborts = new Map<string, AbortController>();
  const turns = new Turns();
  const told = new Map<string, Promise<void>>();

  // Runs tell once everything earlier in the session has reached fusen: a turn's end must not
  // overtake its start, nor the start of the next turn. tell never rejects.
  function inOrder(session: string, tell: () => Promise<void>): void {
    told.set(session, after(told.get(session), tell));
  }

  function signalOf(session: string): AbortSignal {
    let controller = aborts.get(session);
    if (!controller) {
      controller = new AbortController();
      aborts.set(session, controller);
    }
    return controller.signal;
  }

  async function hearTurn({ session, ui }: Turn, onListening: () => void): Promise<void> {
    const signal = signalOf(session);
    // Pi drains a queued follow-up inside the running turn, before agent_end, so it would start no
    // new turn and no new listener. A hand-over in the middle of a turn waits for the turn to end
    // and then starts a fresh one. The follow-up still queues behind a typed turn started meanwhile.
    const deliver = async (text: string): Promise<void> => {
      await turns.untilEnd(session);
      signal.throwIfAborted();
      await pi.sendUserMessage(text, { deliverAs: 'followUp' });
    };
    try {
      await hear({ session, signal }, deliver, onListening);
    } catch (error) {
      if (!signal.aborted) {
        ui?.notify(`fusen: ${String(error)}`, 'error');
      }
    } finally {
      onListening();
    }
  }

  // One listener per turn. A newer turn never kills it: the server replaces it, or it is finishing
  // a hand-over, which killing would deliver twice. Settles once the listener said it is listening,
  // which is when fusen knows the turn started, or closed.
  function startListening(turn: Turn): Promise<void> {
    return new Promise<void>((resolve) => {
      void hearTurn(turn, resolve);
    });
  }

  async function endTurn({ session, ui }: Turn): Promise<void> {
    try {
      await tellTurnEnded(session);
    } catch (error) {
      ui?.notify(`fusen: ${String(error)}`, 'error');
    }
  }

  pi.on('agent_start', (_event, context) => {
    const turn = turnOf(context);
    turns.begin(turn.session);
    inOrder(turn.session, () => startListening(turn));
  });
  const onTurnEnded = (_event: unknown, context: PiContext): void => {
    const turn = turnOf(context);
    turns.end(turn.session);
    inOrder(turn.session, () => endTurn(turn));
  };
  pi.on('agent_settled', onTurnEnded);
  pi.on('agent_end', onTurnEnded);
  // The chat on screen is over, or another one took its place: nothing may listen for it any more. oh-my-pi keeps
  // the extension for the next chat and says session_switch, Pi loads it anew and says session_shutdown.
  const onSessionLeft = (): void => {
    for (const controller of aborts.values()) {
      controller.abort();
    }
    aborts.clear();
    turns.endAll();
    told.clear();
  };
  pi.on('session_switch', onSessionLeft);
  pi.on('session_shutdown', onSessionLeft);
}
