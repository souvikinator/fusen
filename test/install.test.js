import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SCRIPT = path.join(ROOT, 'install.sh');
const SERVER = path.join(ROOT, 'scripts', 'release-server.mjs');

const ARCHES = { x64: 'amd64', arm64: 'arm64' };
const OS_NAMES = { darwin: 'darwin', linux: 'linux' };
const archive = `fusen_1.2.3_${OS_NAMES[process.platform]}_${ARCHES[process.arch]}.tar.gz`;
const port = 20_000 + Math.floor(Math.random() * 20_000);

const created = fs.mkdtempSync(path.join(os.tmpdir(), 'fusen-install-'));
const tmp = fs.realpathSync(created);

// It answers `--version`. Otherwise it says how it was run, and exits as FAKE_FUSEN_EXIT says.
const FAKE_FUSEN = `#!/bin/sh
if [ "$1" = --version ]; then
  echo "fusen v1.2.3"
  exit
fi
if [ -t 0 ]; then
  echo "ran: $* (asking on a terminal)"
else
  echo "ran: $* (asking nowhere)"
fi
exit "\${FAKE_FUSEN_EXIT:-0}"
`;

function sha256(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function publish(folder, checksum) {
  const release = path.join(folder, 'v1.2.3');
  const staging = path.join(folder, 'staging');
  fs.mkdirSync(release, { recursive: true });
  fs.mkdirSync(staging);
  fs.writeFileSync(path.join(staging, 'fusen'), FAKE_FUSEN, { mode: 0o755 });
  execFileSync('tar', ['-C', staging, '-czf', path.join(release, archive), 'fusen']);
  const sum = checksum ?? sha256(path.join(release, archive));
  fs.writeFileSync(path.join(release, 'checksums.txt'), `${sum}  ${archive}\n`);
}

class Releases {
  #child = null;

  async start(folder) {
    this.#child = spawn(process.execPath, [SERVER, String(port), folder], { stdio: ['ignore', 'pipe', 'inherit'] });
    await once(this.#child.stdout, 'data');
    return `http://127.0.0.1:${port}`;
  }

  async stop() {
    if (this.#child === null) {
      return;
    }
    const exited = once(this.#child, 'exit');
    this.#child.kill('SIGTERM');
    await exited;
    this.#child = null;
  }
}

const releases = new Releases();

// The script comes in through stdin, as it does from curl, in a session of its own, which has no terminal.
function install(url, dir, { args = [], env = {} } = {}) {
  return spawnSync('sh', ['-s', '--', ...args], {
    input: fs.readFileSync(SCRIPT),
    env: { ...process.env, ...env, FUSEN_UPDATE_URL: url, FUSEN_INSTALL_DIR: dir },
    encoding: 'utf8',
    detached: true,
  });
}

// The same, as typed in a terminal: Python makes one and runs the pipe in it.
function installOnATerminal(url, dir) {
  const inTerminal = 'import os, pty, sys; sys.exit(os.waitstatus_to_exitcode(pty.spawn(sys.argv[1:])))';
  return spawnSync('python3', ['-c', inTerminal, 'sh', '-c', 'sh -s <"$0"', SCRIPT], {
    env: { ...process.env, FUSEN_UPDATE_URL: url, FUSEN_INSTALL_DIR: dir },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

before(() => {
  assert.ok(OS_NAMES[process.platform] && ARCHES[process.arch], 'unsupported system for this test');
});

after(async () => {
  await releases.stop();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('installs the latest release into the chosen folder', async (t) => {
  const folder = path.join(tmp, 'good');
  publish(folder);
  const url = await releases.start(folder);
  t.after(() => releases.stop());
  const dir = path.join(tmp, 'good-bin');
  const result = install(url, dir);
  assert.equal(result.status, 0, result.stderr);
  const file = path.join(dir, 'fusen');
  fs.accessSync(file, fs.constants.X_OK);
  assert.equal(execFileSync(file, ['--version'], { encoding: 'utf8' }).trim(), 'fusen v1.2.3');
  assert.deepEqual(fs.readdirSync(dir), ['fusen']);
});

test('ends by letting fusen connect the agents, with the terminal to ask on if there is one', async (t) => {
  const folder = path.join(tmp, 'connect');
  publish(folder);
  const url = await releases.start(folder);
  t.after(() => releases.stop());
  const dir = path.join(tmp, 'connect-bin');
  const piped = install(url, dir);
  assert.equal(piped.status, 0, piped.stderr);
  assert.match(piped.stdout, /^ran: install \(asking nowhere\)$/m);
  const named = install(url, dir, { args: ['claude'] });
  assert.match(named.stdout, /^ran: install claude \(asking nowhere\)$/m);
  const typed = installOnATerminal(url, dir);
  assert.equal(typed.status, 0, typed.stdout);
  assert.match(typed.stdout, /^ran: install \(asking on a terminal\)\r?$/m);
  const failed = install(url, dir, { env: { FAKE_FUSEN_EXIT: '3' } });
  assert.equal(failed.status, 3, failed.stdout);
});

test('installs nothing when the checksum does not match', async (t) => {
  const folder = path.join(tmp, 'bad');
  publish(folder, '0'.repeat(64));
  const url = await releases.start(folder);
  t.after(() => releases.stop());
  const dir = path.join(tmp, 'bad-bin');
  const result = install(url, dir);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /checksum/);
  assert.ok(!fs.existsSync(dir) || fs.readdirSync(dir).length === 0, 'nothing may be installed');
});
