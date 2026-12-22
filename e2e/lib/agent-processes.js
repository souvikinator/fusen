// Stand-in agents that are processes of their own, for what fusen does when there are several or one dies. stand-in.js
// is enough for everything else.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('agent-process.js', import.meta.url));

// The sandbox ends whatever is still running when the test is over.
export function agentProcess(sandbox, session) {
  const program = path.join(sandbox.root, 'bin', 'fusen');
  const child = spawn(process.execPath, [SCRIPT, program, session], {
    env: sandbox.env,
    cwd: sandbox.project,
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  const hooks = [];
  child.on('message', ({ id, ...news }) => Object.assign(hooks[id], news));

  // What is known of the hook so far: `pid` once it runs, `code` and what it printed once it has ended.
  const run = (event) => {
    const hook = {};
    const id = hooks.length;
    hooks.push(hook);
    child.send({ id, event });
    return hook;
  };
  return { run, kill: () => child.kill('SIGKILL') };
}
