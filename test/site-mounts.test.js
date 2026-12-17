import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DEMO = path.join(ROOT, 'site/static/demo');
const OVERLAY = path.join(ROOT, 'web/overlay');
const SERVED_AT = '/_fusen/overlay/';
const IMPORT = /(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g;

const importsOf = (file) =>
  fs
    .readFileSync(file, 'utf8')
    .matchAll(IMPORT)
    .map((match) => match[1])
    .toArray();

function mountedOverlayFiles() {
  const config = fs.readFileSync(path.join(ROOT, 'site/hugo.toml'), 'utf8');
  const mount = config.match(/target = 'static\/_fusen\/overlay'\nfiles = \[([^\]]*)\]/);
  assert.ok(mount, 'site/hugo.toml mounts web/overlay at static/_fusen/overlay');
  return new Set(mount[1].matchAll(/'([^']+)'/g).map((match) => match[1]));
}

function overlayFilesTheDemoNeeds() {
  const demoFiles = fs.readdirSync(DEMO).filter((name) => name.endsWith('.js'));
  const queue = demoFiles
    .flatMap((name) => importsOf(path.join(DEMO, name)))
    .filter((spec) => spec.startsWith(SERVED_AT))
    .map((spec) => spec.slice(SERVED_AT.length));
  const needed = new Set();
  while (queue.length > 0) {
    const name = queue.pop();
    if (needed.has(name)) {
      continue;
    }
    needed.add(name);
    const local = importsOf(path.join(OVERLAY, name)).filter((spec) => spec.startsWith('./'));
    queue.push(...local.map((spec) => spec.slice(2)));
  }
  return needed;
}

test('the site serves every overlay file the landing demo imports, directly or not', () => {
  const missing = overlayFilesTheDemoNeeds().difference(mountedOverlayFiles());
  assert.deepEqual([...missing], [], 'add these to the overlay mount in site/hugo.toml');
});
