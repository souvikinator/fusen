// oh-my-pi in a terminal.
import fs from 'node:fs';
import path from 'node:path';
import { OFFLINE, runHeadless } from './plugin-agents.js';

const WORKING = /^\s*⎋ /m;

export const omp = {
  label: 'oh-my-pi',
  program: 'omp',
  // The first that names the session to its commands in PI_SESSION_ID.
  oldest: '18.19.0',
  shell: 'bash',
  shellCall: (command) => ({ name: 'bash', arguments: JSON.stringify({ command }) }),
  sessionVariable: 'PI_SESSION_ID',

  // Settings of an oh-my-pi that has been set up before, plus what `fusen install` adds.
  async setUp(sandbox, modelURL) {
    const config = sandbox.folder('home/.omp/agent');
    const models = `providers:
  fake:
    baseUrl: ${modelURL}/v1
    apiKey: test
    api: openai-completions
    models:
      - id: fake-model
`;
    // It refuses to compact a chat as short as these unless it may keep almost nothing.
    const settings = `modelRoles:
  default: fake/fake-model
startup:
  setupWizard: false
  checkUpdate: false
marketplace:
  autoUpdate: "off"
compaction:
  keepRecentTokens: 1
`;
    fs.writeFileSync(path.join(config, 'models.yml'), models);
    fs.writeFileSync(path.join(config, 'config.yml'), settings);
    await sandbox.fusen(['install', 'omp'], OFFLINE);
    return OFFLINE;
  },

  // Without the early prompt box: it takes keys before the extensions are loaded.
  command: (session) => ['omp', '--offline', '--prepaint=off', ...(session ? [`--resume=${session}`] : [])],
  // The status line starts with π at rest, and with a spinner while it works.
  isReady: (screen) => screen.includes('π >') && !WORKING.test(screen),
  isWorking: (screen) => WORKING.test(screen),
  stopKey: 'Escape',
  quitCommand: '/exit',
  newChatCommand: '/new',
  compactCommand: '/compact',
  hasCompacted: (screen) => screen.includes('Soft compacted'),

  headless: (prompt, { session, env, cwd }) =>
    runHeadless('omp', ['--offline', '-p', prompt, ...(session ? [`--resume=${session}`] : [])], { env, cwd }),
};
