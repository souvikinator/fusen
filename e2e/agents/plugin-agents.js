// What the agents that fusen reaches through a plugin share.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
// A port nothing listens on.
const NOWHERE = 'http://127.0.0.1:9';

// These agents fetch catalogs, updates and packages of their own accord. Everything but this machine is cut off.
export const OFFLINE = { HTTP_PROXY: NOWHERE, HTTPS_PROXY: NOWHERE, NO_PROXY: '127.0.0.1,localhost' };

export async function runHeadless(program, args, { env, cwd }) {
  const running = run(program, args, { env, cwd, timeout: 40_000 });
  running.child.stdin.end();
  const { stdout } = await running;
  return stdout;
}
