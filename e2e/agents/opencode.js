// OpenCode in a terminal.
import fs from 'node:fs';
import path from 'node:path';
import { OFFLINE, runHeadless } from './plugin-agents.js';

// `esc interrupt`, and after the first press `esc again to interrupt`.
const WORKING = /esc (?:again to )?interrupt/;

export const opencode = {
  label: 'OpenCode',
  program: 'opencode',
  shell: 'bash',
  shellCall: (command) => ({ name: 'bash', arguments: JSON.stringify({ command, description: 'Run a command' }) }),
  // Set by fusen's plugin, not by OpenCode.
  sessionVariable: 'FUSEN_SESSION',

  // Settings of an OpenCode that has been set up before, plus what `fusen install` adds.
  async setUp(sandbox, modelURL) {
    const config = sandbox.folder('home/.config/opencode');
    const env = {
      ...OFFLINE,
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
    // OpenCode installs its plugin package next to its settings at start, unless these say it is there already.
    const needed = { dependencies: { '@opencode-ai/plugin': '*' } };
    sandbox.folder('home/.config/opencode/node_modules');
    fs.writeFileSync(path.join(config, 'package.json'), JSON.stringify(needed));
    fs.writeFileSync(path.join(config, 'package-lock.json'), JSON.stringify({ packages: { '': needed } }));
    await sandbox.fusen(['install', 'opencode'], env);
    return env;
  },

  command: (session) => ['opencode', ...(session ? ['--session', session] : [])],
  isReady: (screen) => screen.includes('ctrl+p commands') && !WORKING.test(screen),
  isWorking: (screen) => WORKING.test(screen),
  stopKey: 'Escape',
  asksToStopAgain: (screen) => screen.includes('esc again to interrupt'),
  quitCommand: '/exit',
  newChatCommand: '/new',
  compactCommand: '/compact',
  hasCompacted: (screen) => screen.includes('▣  Compaction'),

  headless: (prompt, { session, env, cwd }) =>
    runHeadless('opencode', ['run', prompt, ...(session ? ['--session', session] : [])], { env, cwd }),
};
