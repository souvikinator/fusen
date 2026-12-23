// Hermes Agent in a terminal, in both of its interfaces.
import fs from 'node:fs';
import path from 'node:path';
import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { expect } from '@playwright/test';
import { isRunning } from '../lib/sandbox.js';
import { runHeadless } from './shared.js';

const run = promisify(execFile);

// An install keeps its Python packages in its own Hermes home, and only starts from a home that holds them. The
// sandbox gets a clone, so nothing is installed and nothing is written to the install. Gives the folder of its code.
async function cloneInstall(env, home) {
  const { stdout } = await run('hermes', ['--print-runtime-command'], { env });
  // The first word is the install's Python: <its home>/tools/<python>/bin/python3.
  const [python] = JSON.parse(stdout);
  const owner = path.resolve(python, '../../../..');
  const installs = path.join(owner, 'installs');
  const clone = path.join(home, 'installs');
  // `-c` clones the files instead of copying their bytes, which takes a Mac a few seconds for the 400 MB.
  await run('cp', [process.platform === 'darwin' ? '-cRp' : '-Rp', installs, clone]);
  for (const key of fs.readdirSync(clone)) {
    const record = path.join(clone, key, 'facts.json');
    fs.writeFileSync(
      record,
      fs.readFileSync(record, 'utf8').replaceAll(installs, () => clone),
    );
  }
  return path.join(owner, 'hermes-agent');
}

// Newer Hermes runs a home's chats in one background service, which the first chat starts and waits for. Starting
// it can take longer than a chat may take to show its prompt, so it runs before the test, as on a machine where
// Hermes has been in use. Older installs have no such service.
async function startService(env, { code, cwd }) {
  if (!fs.existsSync(path.join(code, 'hermes_cli', 'gateway_client.py'))) {
    return;
  }
  // The command a chat starts it with itself.
  const args = ['gateway', 'run', '--quiet', '--idle-exit'];
  spawn('hermes', args, { env, cwd, stdio: 'ignore', detached: true }).unref();
  const state = path.join(env.HERMES_HOME, 'gateway_state.json');
  await expect(() => expect(fs.readFileSync(state, 'utf8')).toContain('"gateway_state":"running"')).toPass();
}

// On a Mac, a service that Hermes starts itself, such as the one after a killed one, is a job of launchd. That lists the
// job until somebody removes it, long after the process and the sandbox are gone.
function forgetJobs(home) {
  const listed = execFileSync('launchctl', ['list'], { encoding: 'utf8' });
  const labels = listed.match(/com\.nousresearch\.hermes\.runtime\.\w+/g) ?? [];
  for (const label of labels) {
    const job = `gui/${process.getuid()}/${label}`;
    if (spawnSync('launchctl', ['print', job], { encoding: 'utf8' }).stdout.includes(`HERMES_HOME => ${home}\n`)) {
      // It may be gone by now, which is fine: every Hermes that starts a job removes the ended ones too.
      spawnSync('launchctl', ['bootout', job]);
    }
  }
}

// The process of the home's background service, when one runs. It is where the chats run, not in their windows.
function servicePid(env) {
  const state = path.join(env.HERMES_HOME, 'gateway_state.json');
  return fs.existsSync(state) ? JSON.parse(fs.readFileSync(state, 'utf8')).pid : undefined;
}

// Hermes lets one window at a time have a chat, and keeps the list in a file that is not there before the first. A window
// that is closed can be gone before it took itself off the list: Hermes passes over those, and so does this.
function isHeld(env, session) {
  const list = path.join(env.HERMES_HOME, 'runtime', 'active_sessions.json');
  const { entries } = fs.existsSync(list) ? JSON.parse(fs.readFileSync(list, 'utf8')) : { entries: [] };
  return entries.some((entry) => entry.session_id === session && isRunning(entry.pid));
}

const resumed = (session) => (session ? ['--resume', session] : []);

export const hermes = {
  label: 'Hermes',
  program: 'hermes',
  oldest: '0.21.6',
  shell: 'terminal',
  shellCall: (command) => ({ name: 'terminal', arguments: JSON.stringify({ command }) }),
  sessionVariable: 'HERMES_SESSION_ID',
  stopKey: 'C-c',
  quitCommand: '/quit',
  newChatCommand: '/new',
  compactCommand: '/compress',
  hasCompacted: (screen) => screen.includes('Compressed:'),
  // Hermes closes the old chat, and fusen's plugin stops listening for it then.
  newChatClosesTheOld: true,
  failedTurnsSince: '1.0.5',
  isHeld,
  // With the service, a chat goes on after its window is gone, and fusen's plugin in it, but not after /quit. Without
  // it, a chat can be open only once.
  traits: (env) =>
    servicePid(env)
      ? {
          turnsSurviveClose: true,
          listensWhenReopened: true,
          quitEndsTheChat: true,
          turnsProcess: () => servicePid(env),
        }
      : { oneWindowPerChat: true, openChatRefusal: /This chat is open in another Hermes window/ },

  // Settings of a Hermes that has been set up before, so it starts at its prompt, plus what `fusen install` adds.
  async setUp(sandbox, modelURL) {
    const home = sandbox.folder('home/.hermes');
    if (process.platform === 'darwin') {
      sandbox.onRemove(() => forgetJobs(home));
    }
    const env = {
      HERMES_HOME: home,
      // A start never installs or updates anything, which would change the install under test.
      HERMES_DISABLE_LAZY_INSTALLS: '1',
    };
    // Block style, as Hermes writes it: fusen adds its lines to that, and not to JSON.
    const config = `model:
  default: fake
  provider: custom
  base_url: ${modelURL}/v1
  api_key: test
  context_length: 200000
approvals:
  mode: "off"
  destructive_slash_confirm: false
updates:
  check: false
# Otherwise it looks for logins of other agents on this computer, such as Claude Code's in the keychain, to use them.
auth:
  adopt_external_logins: false
# Otherwise it finds nothing to compress in a chat as short as these.
compression:
  protect_first_n: 0
  protect_last_n: 1
# Answered before: unanswered, a disk that runs low makes Hermes ask about it in front of the prompt.
sessions:
  auto_prune: false
telemetry:
  shared_metrics:
    enabled: false
    send: false
    offer_version: 2
`;
    fs.writeFileSync(path.join(home, 'config.yaml'), config);
    const code = await cloneInstall({ ...sandbox.env, ...env }, home);
    await sandbox.fusen(['install', 'hermes'], env);
    await startService({ ...sandbox.env, ...env }, { code, cwd: sandbox.project });
    return env;
  },

  headless: (prompt, { session, env, cwd }) =>
    runHeadless('hermes', ['chat', '-q', prompt, ...resumed(session)], { env, cwd }),
};

export const hermesChat = {
  ...hermes,
  column: 'Hermes chat',
  // Hermes 0.21.6 reads an Enter within 50 ms of the last typed key as a new line.
  pauseBeforeEnter: 100,
  command: (session) => ['hermes', ...resumed(session)],
  // The clock of the current turn, in the status bar: it stands still at the prompt and runs during a turn.
  isReady: (screen) => screen.includes('⏲'),
  isWorking: (screen) => screen.includes('⏱'),
  // A turn from the page runs in the service, and this interface never draws it. Without the service, a command typed
  // during a turn waits for its end.
  traits: (env) => ({
    ...hermes.traits(env),
    ...(servicePid(env) ? { hidesPageTurns: true } : { stopsBeforeQuit: true }),
  }),
};

export const hermesTui = {
  ...hermes,
  column: 'Hermes TUI',
  command: (session) => ['hermes', '--tui', ...resumed(session)],
  isReady: (screen) => screen.includes('─ ready │'),
  // After /new the old chat stays at its prompt for a moment, and still gets what is typed then.
  hasStartedNew: (screen) => screen.includes('new session started'),
  isWorking: (screen) => screen.includes('Ctrl+C to interrupt'),
};
