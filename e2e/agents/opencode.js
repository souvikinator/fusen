// OpenCode in a terminal, in both of its major versions.
import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'smol-toml';
import { freePort } from '../lib/sandbox.js';
import { runHeadless } from './shared.js';

// The site names the oldest versions fusen supports.
const listed = parse(fs.readFileSync(new URL('../../site/data/agents.toml', import.meta.url), 'utf8'));
const oldest = listed.agents.find(({ install }) => install === 'opencode');

// `esc interrupt`, and after the first press `esc again to interrupt`.
const WORKING = /esc (?:again to )?interrupt/;

const shellCallTo = (name) => (command) => ({
  name,
  arguments: JSON.stringify({ command, description: 'Run a command' }),
});

// The environment and settings of an OpenCode that has been set up before. Version 2 reads version 1's settings.
function setUpSettings(sandbox, modelURL) {
  const config = sandbox.folder('home/.config/opencode');
  const env = {
    XDG_CONFIG_HOME: path.dirname(config),
    XDG_DATA_HOME: sandbox.folder('home/.local/share'),
    XDG_STATE_HOME: sandbox.folder('home/.local/state'),
    XDG_CACHE_HOME: sandbox.folder('home/.cache'),
    OPENCODE_DISABLE_AUTOUPDATE: '1',
    OPENCODE_DISABLE_MODELS_FETCH: '1',
    OPENCODE_DISABLE_LSP_DOWNLOAD: '1',
  };
  const fake = {
    // Built into OpenCode, so nothing is installed for it.
    npm: '@ai-sdk/openai-compatible',
    options: { baseURL: `${modelURL}/v1`, apiKey: 'test' },
    models: { 'fake-model': {} },
  };
  const settings = {
    autoupdate: false,
    share: 'disabled',
    model: 'fake/fake-model',
    small_model: 'fake/fake-model',
    permission: { bash: 'allow' },
    provider: { fake },
  };
  fs.writeFileSync(path.join(config, 'opencode.json'), JSON.stringify(settings));
  return { config, env };
}

// What both versions' windows have in common.
const terminal = {
  label: 'OpenCode',
  isReady: (screen) => screen.includes('ctrl+p commands') && !WORKING.test(screen),
  isWorking: (screen) => WORKING.test(screen),
  stopKey: 'Escape',
  asksToStopAgain: (screen) => screen.includes('esc again to interrupt'),
  quitCommand: '/exit',
  newChatCommand: '/new',
  compactCommand: '/compact',
};

export const opencode = {
  ...terminal,
  column: 'OpenCode 1',
  program: 'opencode',
  oldest: oldest.min_version,
  shell: 'bash',
  shellCall: shellCallTo('bash'),
  // Set by fusen's plugin, not by OpenCode.
  sessionVariable: 'FUSEN_SESSION',
  hasCompacted: (screen) => screen.includes('▣  Compaction'),

  async setUp(sandbox, modelURL) {
    const { config, env } = setUpSettings(sandbox, modelURL);
    // OpenCode installs its plugin package next to its settings at start, unless these say it is there already.
    const needed = { dependencies: { '@opencode-ai/plugin': '*' } };
    sandbox.folder('home/.config/opencode/node_modules');
    fs.writeFileSync(path.join(config, 'package.json'), JSON.stringify(needed));
    fs.writeFileSync(path.join(config, 'package-lock.json'), JSON.stringify({ packages: { '': needed } }));
    await sandbox.fusen(['install', 'opencode'], env);
    return env;
  },

  command: (session) => ['opencode', ...(session ? ['--session', session] : [])],
  headless: (prompt, { session, env, cwd }) =>
    runHeadless('opencode', ['run', prompt, ...(session ? ['--session', session] : [])], { env, cwd }),
};

// The process of the home's background service, which is where the chats run, not in their windows.
function servicePid(env) {
  const registration = path.join(env.XDG_STATE_HOME, 'opencode', 'service.json');
  return JSON.parse(fs.readFileSync(registration, 'utf8')).pid;
}

export const opencode2 = {
  ...terminal,
  column: 'OpenCode 2',
  // npm installs version 2 under this name too.
  program: 'opencode2',
  oldest: oldest.min_version_2,
  shell: 'shell',
  shellCall: shellCallTo('shell'),
  sessionVariable: 'OPENCODE_SESSION_ID',
  // The prompt is drawn before the model is loaded, and an Enter pressed until then does nothing.
  isReady: (screen) => screen.includes('Build · fake-model') && !WORKING.test(screen),
  hasCompacted: (screen) => screen.includes('Compaction'),
  // The service runs the turns, not the window: it keeps the chat open and answers asks after the window is gone.
  turnsSurviveClose: true,
  listensWhenReopened: true,

  async setUp(sandbox, modelURL) {
    const { env } = setUpSettings(sandbox, modelURL);
    await sandbox.fusen(['install', 'opencode'], env);
    // Every home's service would listen on the same port otherwise.
    await sandbox.run('opencode2', ['service', 'set', 'port', String(await freePort())], env);
    return env;
  },

  traits: (env) => ({ turnsProcess: () => servicePid(env) }),
  command: (session) => ['opencode2', ...(session ? ['--session', session] : [])],
  headless: (prompt, { session, env, cwd }) =>
    runHeadless('opencode2', ['run', prompt, ...(session ? ['--session', session] : [])], { env, cwd }),
};
