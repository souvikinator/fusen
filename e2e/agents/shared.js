// What several agents need.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

export async function runHeadless(program, args, { env, cwd }) {
  const running = run(program, args, { env, cwd, timeout: 40_000 });
  running.child.stdin.end();
  try {
    const { stdout } = await running;
    return stdout;
  } catch (error) {
    // The error holds only what was written as errors, and Hermes says why it refuses in its normal output.
    throw new Error(`${error.message}\n${error.stdout}`, { cause: error });
  }
}
