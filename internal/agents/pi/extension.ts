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
    event: 'agent_settled' | 'agent_end' | 'session_shutdown',
    handler: (event: unknown, context: PiContext) => void,
  ): void;
  sendUserMessage(text: string, options?: { deliverAs?: 'steer' | 'followUp' }): Promise<void>;
}

const FUSEN = '__FUSEN_EXECUTABLE__';
const AGENT = '__FUSEN_AGENT__';

async function passOn(
  stdout: Readable,
  stdin: Writable,
  deliver: (text: string) => Promise<void>,
): Promise<string | null> {
  const lines = createInterface({ input: stdout })[Symbol.asyncIterator]();
  const first = await lines.next();
  if (first.done) {
    return null;
  }
  const text = (JSON.parse(first.value) as { text: string }).text;
  let reply = 'failed\n';
  try {
    await deliver(text);
    reply = 'ok\n';
  } finally {
    stdin.end(reply);
  }
  return text;
}

async function hearOnce(
  session: string,
  cwd: string,
  signal: AbortSignal,
  deliver: (text: string) => Promise<void>,
): Promise<string | null> {
  const child = spawn(FUSEN, ['hook', 'stop', '--agent', AGENT, '--session', session], { cwd, signal });
  child.stdin.on('error', () => {
    // the hook already ended: its exit code says how it went
  });
  let said = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => {
    said += chunk;
  });
  const closed = once(child, 'close') as Promise<[number | null]>;
  const [[code], heard] = await Promise.all([closed, passOn(child.stdout, child.stdin, deliver)]);
  if (code !== 0) {
    throw new Error(`fusen refused to listen: ${said.trim().replace(/^fusen: /u, '')}`);
  }
  return heard;
}

export default function fusen(pi: PiExtensionApi): void {
  let waiting: { controller: AbortController; session: string } | null = null;

  function stopWaiting(): void {
    waiting?.controller.abort();
    waiting = null;
  }

  function forget(controller: AbortController): void {
    if (waiting?.controller === controller) {
      waiting = null;
    }
  }

  async function listenUntilDone(context: PiContext, signal: AbortSignal): Promise<void> {
    const session = context.sessionManager.getSessionId();
    const deliver = (text: string): Promise<void> => pi.sendUserMessage(text, { deliverAs: 'followUp' });
    let heard: string | null = '';
    while (heard !== null) {
      heard = await hearOnce(session, context.cwd, signal, deliver);
    }
  }

  async function listen(context: PiContext): Promise<void> {
    const session = context.sessionManager.getSessionId();
    if (waiting?.session === session) {
      return;
    }
    stopWaiting();
    const controller = new AbortController();
    waiting = { controller, session };
    try {
      await listenUntilDone(context, controller.signal);
    } catch (error) {
      if (!controller.signal.aborted) {
        context.ui?.notify(`fusen: ${String(error)}`, 'error');
      }
    } finally {
      forget(controller);
    }
  }

  pi.on('agent_settled', (_event, context) => void listen(context));
  pi.on('agent_end', (_event, context) => void listen(context));
  pi.on('session_shutdown', stopWaiting);
}
