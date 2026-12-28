import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PLUGIN = path.join(ROOT, 'plugins', 'fusen');
const HERMES = path.join('plugins', 'hermes');
const PI = path.join('dist', 'pi-fusen');

const built = fs.mkdtempSync(path.join(os.tmpdir(), 'fusen-packages-'));

before(() => {
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'plugin-packages.mjs'), built]);
});

after(() => {
  fs.rmSync(built, { recursive: true });
});

function filesIn(folder) {
  const names = fs
    .readdirSync(folder, { recursive: true })
    .filter((name) => fs.statSync(path.join(folder, name)).isFile());
  return Object.fromEntries(names.map((name) => [name, fs.readFileSync(path.join(folder, name), 'utf8')]));
}

const readJSON = (...file) => JSON.parse(fs.readFileSync(path.join(...file), 'utf8'));

test('the Hermes plugin in the repo is the one its script makes', () => {
  assert.deepEqual(filesIn(path.join(ROOT, HERMES)), filesIn(path.join(built, HERMES)), 'run `make plugin-packages`');
});

test('the Hermes plugin is not called fusen: Hermes names its folder after it, and `fusen install` owns that one', () => {
  assert.equal(readJSON(built, HERMES, 'plugin.json').name, 'fusen-comments');
});

test("Pi's gallery lists the npm package, and Pi finds the skill in it", () => {
  const manifest = readJSON(built, PI, 'package.json');
  assert.ok(manifest.keywords.includes('pi-package'));
  assert.deepEqual(manifest.pi.skills, ['./skills']);
});

for (const folder of [HERMES, PI]) {
  test(`${folder} carries the plugin's skill, README, license and version`, () => {
    const files = filesIn(path.join(built, folder));
    const plugin = filesIn(PLUGIN);
    for (const name of ['README.md', 'LICENSE', path.join('skills', 'fusen', 'SKILL.md')]) {
      assert.equal(files[name], plugin[name], name);
    }
    const manifest = JSON.parse(files['plugin.json'] ?? files['package.json']);
    assert.equal(manifest.version, JSON.parse(plugin['plugin.json']).version);
  });
}
