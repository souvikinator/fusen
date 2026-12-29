// Mirrored in internal/agents/pi/extension.ts (each is installed alone): change both together.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';

const FUSEN = '__FUSEN_EXECUTABLE__';
const AGENT = '__FUSEN_AGENT__';
// The variables fusen reads to tell which session of another agent ran a command.
const FOREIGN_SESSION_VARIABLES = '__FUSEN_FOREIGN_SESSION_VARIABLES__';

async function answer(stdin, text, deliver) {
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
async function readLines(stdout, stdin, deliver, onListening) {
  const lines = createInterface({ input: stdout });
  for await (const line of lines) {
    const message = JSON.parse(line);
    if (message.listening) {
      onListening();
    } else {
      await answer(stdin, message.text, deliver);
    }
  }
}

async function hear({ session, signal }, deliver, onListening) {
  const child = spawn(FUSEN, ['hook', 'listen', '--agent', AGENT, '--session', session], { signal });
  child.stdin.on('error', () => {
    // the hook already ended: its exit code says how it went
  });
  let said = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    said += chunk;
  });
  const [[code]] = await Promise.all([
    once(child, 'close'),
    readLines(child.stdout, child.stdin, deliver, onListening),
  ]);
  if (code !== 0) {
    throw new Error(`fusen refused to listen: ${said.trim().replace(/^fusen: /u, '')}`);
  }
}

// Tells fusen the turn ended, so the page stops showing the agent working, and comments can go out.
async function tellTurnEnded(session) {
  const child = spawn(FUSEN, ['hook', 'turn-ended', '--agent', AGENT, '--session', session], { stdio: 'ignore' });
  const [code] = await once(child, 'close');
  if (code !== 0) {
    throw new Error(`fusen hook turn-ended failed with exit code ${code}`);
  }
}

async function after(earlier, tell) {
  await earlier;
  await tell();
}

// The part that is the same in every version of OpenCode. It is told when a turn starts, when it ends
// and when a session is deleted, and it is given how to prompt a session and how to report an error.
class Sessions {
  #prompt;
  #report;
  // Per session: the abort controller of its listeners, the turn the agent is in, and the last
  // thing told to fusen, so fusen hears each turn's start and end in the order they happened.
  #aborts = new Map();
  #turns = new Map();
  #told = new Map();

  constructor({ prompt, report }) {
    this.#prompt = prompt;
    this.#report = report;
  }

  async #untilIdle(sessionID) {
    await this.#turns.get(sessionID)?.promise;
  }

  async #deliver(sessionID, text, signal) {
    await this.#untilIdle(sessionID);
    signal.throwIfAborted();
    await this.#prompt(sessionID, text);
  }

  #signalOf(sessionID) {
    if (!this.#aborts.has(sessionID)) {
      this.#aborts.set(sessionID, new AbortController());
    }
    return this.#aborts.get(sessionID).signal;
  }

  // Runs tell once everything earlier in the session has reached fusen: a turn's end must not
  // overtake its start, nor the start of the next turn. tell never rejects.
  #inOrder(sessionID, tell) {
    this.#told.set(sessionID, after(this.#told.get(sessionID), tell));
  }

  // One listener per turn. A newer turn never kills it: the server replaces it, or it is finishing
  // a hand-over, which killing would deliver twice. Settles once the listener said it is listening,
  // which is when fusen knows the turn started, or closed.
  #startListening(sessionID) {
    return new Promise((resolve) => {
      void this.#hear(sessionID, resolve);
    });
  }

  async #hear(sessionID, onListening) {
    const signal = this.#signalOf(sessionID);
    try {
      const where = { session: sessionID, signal };
      await hear(where, (text) => this.#deliver(sessionID, text, signal), onListening);
    } catch (error) {
      if (!signal.aborted) {
        await this.#report(error);
      }
    } finally {
      onListening();
    }
  }

  async #endTurn(sessionID) {
    try {
      await tellTurnEnded(sessionID);
    } catch (error) {
      await this.#report(error);
    }
  }

  inTurn(sessionID) {
    return this.#turns.has(sessionID);
  }

  turnStarted(sessionID) {
    if (this.#turns.has(sessionID)) {
      return;
    }
    this.#turns.set(sessionID, Promise.withResolvers());
    this.#inOrder(sessionID, () => this.#startListening(sessionID));
  }

  turnEnded(sessionID) {
    this.#turns.get(sessionID)?.resolve();
    this.#turns.delete(sessionID);
    this.#inOrder(sessionID, () => this.#endTurn(sessionID));
  }

  sessionDeleted(sessionID) {
    this.#aborts.get(sessionID)?.abort();
    this.#aborts.delete(sessionID);
    this.#told.delete(sessionID);
    this.#turns.get(sessionID)?.resolve();
    this.#turns.delete(sessionID);
  }

  // Ends every listener, also those of sessions that are between turns.
  close() {
    for (const sessionID of this.#aborts.keys()) {
      this.sessionDeleted(sessionID);
    }
  }
}

// OpenCode 1.

const sessionIdOf = (event) => event.properties?.sessionID ?? event.properties?.info?.id;
const isBusyEvent = (event) => event.type === 'session.status' && event.properties?.status?.type === 'busy';

// OpenCode's client doesn't throw when OpenCode refuses: it returns the error.
async function promptAsync(client, sessionID, text) {
  const { error } = await client.session.promptAsync({
    path: { id: sessionID },
    body: { parts: [{ type: 'text', text }] },
  });
  if (error) {
    throw new Error(`OpenCode refused the comments: ${JSON.stringify(error)}`);
  }
}

async function logError(client, error) {
  try {
    await client.app.log({ body: { service: 'fusen', level: 'error', message: String(error) } });
  } catch {
    // nowhere left to report to
  }
}

function onEvent(sessions, event) {
  const sessionID = sessionIdOf(event);
  if (!sessionID) {
    return;
  }
  if (event.type === 'session.idle') {
    sessions.turnEnded(sessionID);
  } else if (isBusyEvent(event)) {
    sessions.turnStarted(sessionID);
  } else if (event.type === 'session.deleted') {
    sessions.sessionDeleted(sessionID);
  }
}

function server({ client }) {
  const sessions = new Sessions({
    prompt: (sessionID, text) => promptAsync(client, sessionID, text),
    report: (error) => logError(client, error),
  });
  return Promise.resolve({
    event: ({ event }) => {
      onEvent(sessions, event);
      return Promise.resolve();
    },
    // Lets `fusen open` tell which session ran it. Plain terminals have no session.
    'shell.env': ({ sessionID }, output) => {
      if (sessionID) {
        output.env.FUSEN_SESSION = sessionID;
      }
      return Promise.resolve();
    },
  });
}

// OpenCode 2. It runs the plugin once for every folder it has open, and each instance hears the events of every
// session.

const TURN_ENDS = new Set(['session.execution.succeeded', 'session.execution.failed', 'session.execution.interrupted']);

async function isHere(ctx, sessionID) {
  try {
    const { location } = await ctx.session.get({ sessionID });
    return location.directory === ctx.location.directory && location.workspaceID === ctx.location.workspaceID;
  } catch (error) {
    // deleted since: its `session.deleted` follows
    if (error._tag === 'SessionNotFoundError') {
      return false;
    }
    throw error;
  }
}

// The instance of a session's folder takes its turn when it starts, and tells of its end wherever the session is by
// then. `elsewhere` holds the turns that are another instance's.
async function onExecution({ ctx, sessions, elsewhere }, type, sessionID) {
  if (type === 'session.execution.started') {
    if (sessions.inTurn(sessionID)) {
      return;
    }
    if (await isHere(ctx, sessionID)) {
      sessions.turnStarted(sessionID);
    } else {
      elsewhere.add(sessionID);
    }
  } else if (sessions.inTurn(sessionID)) {
    sessions.turnEnded(sessionID);
  } else if (!elsewhere.delete(sessionID) && (await isHere(ctx, sessionID))) {
    // This instance was loaded during the turn, by a reload, so the session has no listener any more.
    sessions.turnStarted(sessionID);
    sessions.turnEnded(sessionID);
  }
}

async function follow(instance, events, report) {
  for await (const { type, data } of events) {
    try {
      if (type === 'session.deleted') {
        instance.elsewhere.delete(data.sessionID);
        instance.sessions.sessionDeleted(data.sessionID);
      } else if (type === 'session.execution.started' || TURN_ENDS.has(type)) {
        await onExecution(instance, type, data.sessionID);
      }
    } catch (error) {
      report(error);
    }
  }
}

// OpenCode 2 gives a plugin no logger: this shows where OpenCode prints, which its background service doesn't.
function printError(error) {
  console.error('fusen:', String(error));
}

async function followSessions(ctx) {
  const sessions = new Sessions({
    // Throws when OpenCode refuses.
    prompt: (sessionID, text) => ctx.session.prompt({ sessionID, text }),
    report: printError,
  });
  const stop = new AbortController();
  const events = ctx.event.subscribe({ signal: stop.signal });
  void follow({ ctx, sessions, elsewhere: new Set() }, events, printError).catch(printError);
  // A shell that OpenCode runs belongs to its session, whatever the service was started from. OpenCode sets
  // OPENCODE_SESSION_ID in it itself.
  await ctx.shell.hook('create.before', ({ env }) => {
    for (const name of FOREIGN_SESSION_VARIABLES) {
      delete env[name];
    }
  });
  return () => {
    stop.abort();
    sessions.close();
  };
}

function setup(ctx) {
  // OpenCode 1.17.20 and later call this besides server(), with a context that has no sessions.
  return ctx.session ? followSessions(ctx) : undefined;
}

export default { id: 'fusen', server, setup };
