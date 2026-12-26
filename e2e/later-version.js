// Builds a fusen of a later version, for the test of an update. Compiling is slow, so it is done before any test's time
// runs.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = fileURLToPath(new URL('..', import.meta.url));

export const LATER_VERSION = path.join(REPO, 'dist', 'fusen-later');

export function buildLaterVersion() {
  execFileSync('go', ['build', '-ldflags', '-X main.version=v99.0.0', '-o', LATER_VERSION, './cmd/fusen'], {
    cwd: REPO,
  });
}
