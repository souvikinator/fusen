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

// It answers `--version` and otherwise says how it was called.
const FAKE_FUSEN = '#!/bin/sh\n[ "$1" = --version ] && echo "fusen v1.2.3" || echo "ran: $*"\n';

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

// The script comes in through stdin, as it does from curl.
function install(url, dir, ...args) {
  return spawnSync('sh', ['-s', '--', ...args], {
    input: fs.readFileSync(SCRIPT),
    env: { ...process.env, FUSEN_UPDATE_URL: url, FUSEN_INSTALL_DIR: dir },
    encoding: 'utf8',
  });
}

before(() => {
  assert.ok(OS_NAMES[process.platform] && ARCHES[process.arch], 'unsupported system for this test');
});

after(async () => {
  await releases.stop();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('installs the latest release into the chosen folder', async () => {
  const folder = path.join(tmp, 'good');
  publish(folder);
  const url = await releases.start(folder);
  const dir = path.join(tmp, 'good-bin');
  const result = install(url, dir);
  assert.equal(result.status, 0, result.stderr);
  const file = path.join(dir, 'fusen');
  fs.accessSync(file, fs.constants.X_OK);
  assert.equal(execFileSync(file, ['--version'], { encoding: 'utf8' }).trim(), 'fusen v1.2.3');
  assert.deepEqual(fs.readdirSync(dir), ['fusen']);
  assert.match(result.stdout, /^ran: install$/m);
  const named = install(url, dir, 'claude');
  assert.equal(named.status, 0, named.stderr);
  assert.match(named.stdout, /^ran: install claude$/m);
  await releases.stop();
});

test('installs nothing when the checksum does not match', async () => {
  const folder = path.join(tmp, 'bad');
  publish(folder, '0'.repeat(64));
  const url = await releases.start(folder);
  const dir = path.join(tmp, 'bad-bin');
  const result = install(url, dir);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /checksum/);
  assert.ok(!fs.existsSync(dir) || fs.readdirSync(dir).length === 0, 'nothing may be installed');
});
