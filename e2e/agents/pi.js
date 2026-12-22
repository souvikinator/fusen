// Pi in a terminal.
import fs from 'node:fs';
import path from 'node:path';
import { OFFLINE, runHeadless } from './plugin-agents.js';

const WORKING = /[\u{2800}-\u{28FF}] Working/u;

export const pi = {
  label: 'Pi',
  program: 'pi',
  // The first that names the session to its commands in PI_SESSION_ID.
  oldest: '0.82.0',
  shell: 'bash',
  shellCall: (command) => ({ name: 'bash', arguments: JSON.stringify({ command }) }),
  sessionVariable: 'PI_SESSION_ID',

  // Settings of a Pi that has been set up before, plus what `fusen install` adds.
  async setUp(sandbox, modelURL) {
    const config = sandbox.folder('home/.pi/agent');
    // Offline, so it downloads no search tools and checks for no update.
    const env = { ...OFFLINE, PI_CODING_AGENT_DIR: config, PI_OFFLINE: '1' };
    const fake = {
      baseUrl: `${modelURL}/v1`,
      api: 'openai-completions',
      apiKey: 'test',
      models: [{ id: 'fake-model' }],
    };
    fs.writeFileSync(path.join(config, 'models.json'), JSON.stringify({ providers: { fake } }));
    const settings = {
      defaultProvider: 'fake',
      defaultModel: 'fake-model',
      // Otherwise it refuses to compact a chat as short as these.
      compaction: { keepRecentTokens: 1 },
    };
    fs.writeFileSync(path.join(config, 'settings.json'), JSON.stringify(settings));
    await sandbox.fusen(['install', 'pi'], env);
    return env;
  },

  command: (session) => ['pi', ...(session ? ['--session', session] : [])],
  // The size of the context window, in the footer.
  isReady: (screen) => screen.includes('/128k') && !WORKING.test(screen),
  isWorking: (screen) => WORKING.test(screen),
  stopKey: 'Escape',
  newChatClosesTheOld: true,
  quitCommand: '/quit',
  newChatCommand: '/new',
  compactCommand: '/compact',
  hasCompacted: (screen) => screen.includes('Compacted from'),

  headless: (prompt, { session, env, cwd }) =>
    runHeadless('pi', ['-p', prompt, ...(session ? ['--session', session] : [])], { env, cwd }),
};
