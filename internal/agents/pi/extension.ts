// Mirrored in internal/agents/opencode/plugin.js (each is installed alone): change both together.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import type { Readable, Writable } from 'node:stream';
import { createInterface } from 'node:readline';

interface PiContext {
  cwd: string;
  sessionManager: { getSessionId(): string };
  ui?: { notify(message: string, level: 'error'): void };
}

interface PiExtensionApi {
  on(
    event: 'agent_start' | 'agent_settled' | 'agent_end' | 'session_shutdown',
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
  cwd: string;
  signal: AbortSignal;
}

async function hear(
  { session, cwd, signal }: Listener,
  deliver: (text: string) => Promise<void>,
  onListening: () => void,
): Promise<void> {
  const child = spawn(FUSEN, ['hook', 'listen', '--agent', AGENT, '--session', session], { cwd, signal });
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
async function tellTurnEnded(context: PiContext): Promise<void> {
  const session = context.sessionManager.getSessionId();
  const child = spawn(FUSEN, ['hook', 'turn-ended', '--agent', AGENT, '--session', session], {
    cwd: context.cwd,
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

export default function fusen(pi: PiExtensionApi): void {
  // Per session: the abort controller of its listeners, and the last thing told to fusen, so fusen
  // hears each turn's start and end in the order they happened.
  const aborts = new Map<string, AbortController>();
  const told = new Map<string, Promise<void>>();

  // Runs tell once everything earlier in the session has reached fusen: a turn's end must not
  // overtake its start, nor the start of the next turn. tell never rejects.
  function inOrder(context: PiContext, tell: () => Promise<void>): void {
    const session = context.sessionManager.getSessionId();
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

  async function hearTurn(context: PiContext, onListening: () => void): Promise<void> {
    const session = context.sessionManager.getSessionId();
    const signal = signalOf(session);
    // A follow-up waits for a running turn, so a hand-over in the middle of one is safe.
    const deliver = (text: string): Promise<void> => pi.sendUserMessage(text, { deliverAs: 'followUp' });
    try {
      await hear({ session, cwd: context.cwd, signal }, deliver, onListening);
    } catch (error) {
      if (!signal.aborted) {
        context.ui?.notify(`fusen: ${String(error)}`, 'error');
      }
    } finally {
      onListening();
    }
  }

  // One listener per turn. A newer turn never kills it: the server replaces it, or it is finishing
  // a hand-over, which killing would deliver twice. Settles once the listener said it is listening,
  // which is when fusen knows the turn started, or closed.
  function startListening(context: PiContext): Promise<void> {
    return new Promise<void>((resolve) => {
      void hearTurn(context, resolve);
    });
  }

  async function endTurn(context: PiContext): Promise<void> {
    try {
      await tellTurnEnded(context);
    } catch (error) {
      context.ui?.notify(`fusen: ${String(error)}`, 'error');
    }
  }

  pi.on('agent_start', (_event, context) => {
    inOrder(context, () => startListening(context));
  });
  pi.on('agent_settled', (_event, context) => {
    inOrder(context, () => endTurn(context));
  });
  pi.on('agent_end', (_event, context) => {
    inOrder(context, () => endTurn(context));
  });
  pi.on('session_shutdown', () => {
    for (const controller of aborts.values()) {
      controller.abort();
    }
    aborts.clear();
    told.clear();
  });
}
