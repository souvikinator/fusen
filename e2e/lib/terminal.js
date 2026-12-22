// The terminals the agents of one test run in: a tmux server of their own, so yours is never touched.
import { execFileSync } from 'node:child_process';

const SIZE = ['-x', '160', '-y', '50'];
const SCROLLBACK = '-2000';

export function createTerminals(socket) {
  const tmux = (...args) => execFileSync('tmux', ['-S', socket, '-f', '/dev/null', ...args], { encoding: 'utf8' });
  const all = [];

  const open = ({ command, cwd, env }) => {
    const name = `chat${all.length}`;
    const target = ['-t', name];
    const assignments = Object.entries(env).map(([key, value]) => `${key}=${value}`);
    // `env -i`, because tmux would otherwise hand on the environment it was started from.
    const program = ['env', '-i', ...assignments, ...command];
    const keepAfterExit = [';', 'set-option', '-w', 'remain-on-exit', 'on'];
    tmux('new-session', '-d', '-s', name, ...SIZE, '-c', cwd, ...program, ...keepAfterExit);
    let last = null;
    // Everything the terminal has shown. It can still be read after the window is closed, for a failure's evidence.
    const log = () => last ?? tmux('capture-pane', '-p', '-J', ...target, '-S', SCROLLBACK);
    const terminal = {
      type: (text) => tmux('send-keys', ...target, '-l', '--', text),
      press: (key) => tmux('send-keys', ...target, key),
      // Only what is on the screen now: a line that scrolled away says nothing about the agent's state.
      screen: () => tmux('capture-pane', '-p', '-J', ...target),
      log,
      pid: () => Number(tmux('display-message', '-p', ...target, '#{pane_pid}')),
      hasExited: () => tmux('display-message', '-p', ...target, '#{pane_dead}').trim() === '1',
      isOpen: () => last === null,
      // What closing the window does: the program in it gets a hang-up.
      close: () => {
        last = log();
        tmux('kill-session', ...target);
      },
    };
    all.push(terminal);
    return terminal;
  };

  const closeAll = () => {
    const stillOpen = all.filter((terminal) => terminal.isOpen());
    for (const terminal of stillOpen) {
      terminal.close();
    }
  };

  return { all, open, closeAll };
}
