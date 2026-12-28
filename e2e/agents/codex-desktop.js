// Codex in the ChatGPT desktop app. lib/codex-app.js stands in for the app's window.
import fs from 'node:fs';
import { codexAppChats } from '../lib/codex-app.js';
import { codex, setUpCodex } from './codex.js';

const program = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex';

export const codexDesktop = {
  label: codex.label,
  column: 'Codex desktop (its engine)',
  program: fs.existsSync(program) ? program : undefined,
  shell: codex.shell,
  shellCall: codex.shellCall,
  sessionVariable: codex.sessionVariable,
  skillCue: codex.skillCue,
  chatsIn: codexAppChats,

  async setUp(sandbox, modelURL) {
    // The newer models run commands from code they write, which the fake model can't do.
    const env = await setUpCodex(sandbox, modelURL, { program, model: 'gpt-5.5' });
    // How the app names itself to its server, and what fusen knows it by.
    return { ...env, CODEX_INTERNAL_ORIGINATOR_OVERRIDE: 'Codex Desktop' };
  },

  command: () => [program, 'app-server'],
  oneWindowPerChat: true,
  queuesAsks: true,
};
