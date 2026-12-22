// Claude Code in a terminal.
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

export const claude = {
  label: 'Claude Code',
  program: 'claude',
  shell: 'Bash',
  shellCall: (command) => ({ name: 'Bash', arguments: JSON.stringify({ command }) }),
  sessionVariable: 'CLAUDE_CODE_SESSION_ID',

  // Settings of a Claude that has been set up before, so it starts at its prompt, plus what `fusen install` adds.
  async setUp(sandbox, modelURL) {
    const config = sandbox.folder('home/.claude');
    const env = {
      // Its usual place, but named: with a folder named, Claude never looks up your login in the Mac's keychain.
      CLAUDE_CONFIG_DIR: config,
      ANTHROPIC_BASE_URL: modelURL,
      ANTHROPIC_AUTH_TOKEN: 'test',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      DISABLE_AUTOUPDATER: '1',
    };
    const trusted = { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true };
    const known = { hasCompletedOnboarding: true, theme: 'dark', projects: { [sandbox.project]: trusted } };
    fs.writeFileSync(path.join(config, '.claude.json'), JSON.stringify(known));
    fs.writeFileSync(path.join(config, 'settings.json'), JSON.stringify({ permissions: { allow: ['Bash'] } }));
    await sandbox.fusen(['install', 'claude'], env);
    return env;
  },

  // Naming the permission mode also skips the first-run notice about auto mode.
  command: (session) => ['claude', '--permission-mode', 'default', ...(session ? ['--resume', session] : [])],
  isReady: (screen) => screen.includes('? for shortcuts'),
  isWorking: (screen) => screen.includes('esc to interrupt'),
  stopKey: 'Escape',
  listensWhenReopened: true,
  quitCommand: '/exit',
  newChatCommand: '/clear',
  compactCommand: '/compact',
  hasCompacted: (screen) => screen.includes('Compacted'),

  async headless(prompt, { session, env, cwd }) {
    const args = ['-p', prompt, ...(session ? ['--resume', session] : [])];
    const running = run('claude', args, { env, cwd, timeout: 40_000 });
    running.child.stdin.end();
    const { stdout } = await running;
    return stdout;
  },
};
