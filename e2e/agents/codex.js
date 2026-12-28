// Codex in a terminal. Its turns run in an app-server daemon, one for each settings folder, which outlives the window.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { runHeadless } from './shared.js';

const run = promisify(execFile);

// Codex runs no hook you haven't trusted, by a hash that it computes itself, so ask it for the hashes. A short-lived
// server of its own answers, over its input and output.
async function hooksOf(program, env, cwd) {
  const server = spawn(program, ['app-server'], { env, cwd, stdio: ['pipe', 'pipe', 'ignore'], timeout: 20_000 });
  const send = (message) => {
    server.stdin.write(`${JSON.stringify(message)}\n`);
  };
  send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'e2e', version: '1' } } });
  send({ method: 'initialized' });
  send({ id: 2, method: 'hooks/list', params: {} });
  const lines = readline.createInterface({ input: server.stdout });
  for await (const line of lines) {
    const answer = JSON.parse(line);
    if (answer.id === 2) {
      server.stdin.end();
      return answer.result.data.flatMap((folder) => folder.hooks);
    }
  }
  throw new Error('codex app-server quit before it listed the hooks');
}

// The daemon keeps its sockets in a folder under /tmp that all Codex share, and leaves only links to them in its own.
function removeSockets(home) {
  const folders = ['app-server-control', 'app-server-daemon'].map((name) => path.join(home, name));
  const links = folders
    .filter((folder) => fs.existsSync(folder))
    .flatMap((folder) => fs.readdirSync(folder, { withFileTypes: true }))
    .filter((entry) => entry.isSymbolicLink());
  for (const link of links) {
    const socket = fs.readlinkSync(path.join(link.parentPath, link.name));
    fs.rmSync(socket, { force: true });
    fs.rmSync(`${socket}.lock`, { force: true });
  }
}

// Settings of a Codex that has been set up before, so it starts at its prompt, plus what `fusen install` adds.
export async function setUpCodex(sandbox, modelURL, { program, model }) {
  const home = sandbox.folder('home/.codex');
  const env = { CODEX_HOME: home };
  sandbox.onRemove(() => removeSockets(home));
  const config = path.join(home, 'config.toml');
  const settings = `model = "${model}"
model_provider = "fake"
approval_policy = "never"
sandbox_mode = "danger-full-access"
check_for_update_on_startup = false
# Typed by the tests, a message arrives all at once, and Codex would take its Enter for part of a paste.
disable_paste_burst = true

[analytics]
enabled = false

[model_providers.fake]
name = "fake"
base_url = "${modelURL}/v1"
wire_api = "responses"

[projects."${sandbox.project}"]
trust_level = "trusted"

[tui]
screen_reader_detection_done = true
animations = false
`;
  fs.writeFileSync(config, settings);
  await sandbox.fusen(['install', 'codex'], env);
  const hooks = await hooksOf(program, { ...sandbox.env, ...env }, sandbox.project);
  const trusted = hooks.map((hook) => `\n[hooks.state."${hook.key}"]\ntrusted_hash = "${hook.currentHash}"\n`);
  fs.appendFileSync(config, trusted.join(''));
  return env;
}

export const codex = {
  label: 'Codex',
  program: 'codex',
  shell: 'exec_command',
  shellCall: (command) => ({ name: 'exec_command', arguments: JSON.stringify({ cmd: command }) }),
  sessionVariable: 'CODEX_SESSION_ID',
  skillCue: '- html-pages-reports-and-mockups-with-fusen: ',

  async setUp(sandbox, modelURL) {
    const env = await setUpCodex(sandbox, modelURL, { program: 'codex', model: 'gpt-5.6' });
    // The daemon would otherwise look for a newer Codex to install.
    const daemon = sandbox.folder('home/.codex/app-server-daemon');
    fs.writeFileSync(path.join(daemon, 'settings.json'), JSON.stringify({ autoUpdateEnabled: false }));
    // A Codex used before has its daemon installed. The first start copies Codex there, which takes long, and
    // meanwhile the window already shows a prompt that nothing answers.
    await run('codex', ['app-server', 'daemon', 'start'], { env: { ...sandbox.env, ...env }, cwd: sandbox.project });
    return env;
  },

  command: (session) => ['codex', ...(session ? ['resume', session] : [])],
  // Codex doesn't use the daemon with `-c`, whatever it sets.
  commandOutsideService: ['codex', '-c', 'tui.animations=false'],
  // The prompt is drawn before the chat has started. The permissions line comes once it has.
  isReady: (screen) => screen.includes('? for shortcuts') && screen.includes('permissions:'),
  isWorking: (screen) => screen.includes('esc to interrupt'),
  stopKey: 'Escape',
  // The daemon runs the turns, not the window: it keeps the chat open and answers asks after the window is gone.
  turnsSurviveClose: true,
  listensWhenReopened: true,
  openChatRefusal: /already has an active writer/,
  turnsProcess(sandbox) {
    const file = path.join(sandbox.root, 'home/.codex/app-server-daemon/daemon.pid');
    return JSON.parse(fs.readFileSync(file, 'utf8')).pid;
  },
  quitCommand: '/quit',
  newChatCommand: '/new',
  compactCommand: '/compact',
  hasCompacted: (screen) => screen.includes('Context compacted'),

  headless(prompt, { session, env, cwd }) {
    const args = ['exec', '--skip-git-repo-check', ...(session ? ['resume', session] : []), prompt];
    return runHeadless('codex', args, { env, cwd });
  },
};
