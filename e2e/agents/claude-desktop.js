// Claude Code in the Claude desktop app. lib/claude-app.js stands in for the app's window.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { claudeAppChats } from '../lib/claude-app.js';
import { claude } from './claude.js';

// The app keeps a Claude Code of its own, one folder for each version with a build in it, and runs the newest.
const FOLDER = path.join('Library', 'Application Support', 'Claude', 'claude-code');

function newestIn(folder) {
  const versions = fs.existsSync(folder) ? fs.readdirSync(folder).filter((name) => /^\d+\.\d+\.\d+$/.test(name)) : [];
  const version = versions.toSorted((one, other) => one.localeCompare(other, 'en', { numeric: true })).at(-1);
  if (version === undefined) {
    return {};
  }
  const [build] = fs.readdirSync(path.join(folder, version));
  return { version, program: path.join(folder, version, build, 'claude.app', 'Contents', 'MacOS', 'claude') };
}

const { version, program } = newestIn(path.join(os.homedir(), FOLDER));

export const claudeDesktop = {
  label: claude.label,
  column: 'Claude desktop (its engine)',
  program,
  // Older ones have no hook for a stopped turn.
  oldest: '2.1.335',
  shell: claude.shell,
  shellCall: claude.shellCall,
  sessionVariable: claude.sessionVariable,
  chatsIn: claudeAppChats,

  async setUp(sandbox, modelURL) {
    // For fusen doctor, which goes by the folder's name.
    sandbox.folder(path.join('home', FOLDER, version));
    const env = await claude.setUp(sandbox, modelURL);
    // Claude Code runs hooks that wait for comments only where somebody attends the chat, and tells by this.
    return { ...env, CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' };
  },

  command: (session) => [
    program,
    '--output-format=stream-json',
    '--input-format=stream-json',
    '--verbose',
    '--setting-sources=user,project,local',
    '--permission-mode=default',
    ...(session ? ['--resume', session] : []),
  ],
  listensWhenReopened: true,
  oneWindowPerChat: true,
};
