import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const FOLDERS = [
  'web/overlay',
  'web/viewer',
  'web/worker',
  'site/static',
  'site/static/demo',
  'demo/static',
  'demo/static/report',
  'demo/static/standin',
];
const SINK =
  /\b(?:innerHTML|outerHTML|insertAdjacentHTML|dangerouslySetInnerHTML|srcdoc|createContextualFragment|DOMParser|document\.write(?:ln)?|eval\(|new Function\b|(?:href|src|action|formaction)=\$\{|\.(?:href|src|action|formaction) = )/gi;

// Every place a script hands the browser markup or an address. Each is safe for the reason beside it.
const KNOWN = {
  'web/overlay/host.js': ['innerHTML'], // fusen's own stylesheet, a constant
  'site/static/demo/ui.js': ['innerHTML'], // the same, on the website's demo
  'demo/static/report/opened.js': ['.src = '], // fusen's own probe, a constant
  'web/viewer/viewer.js': ['srcdoc'], // the gist's page, in a sandbox with no origin
  'web/overlay/components.js': ['href=${'], // a markdown link: http, https or mailto only
  'web/overlay/share.js': ['href=${', '.href = '], // a fixed docs section on fusen's website; the downloaded copy's blob
  'web/overlay/palette.js': ['href=${'], // fusen's website, from the build
  'web/overlay/bar.js': ['href=${'], // the same
  'web/overlay/home.js': ['href=${'], // the same
  'web/overlay/photo.js': ['DOMParser', '.src = '], // the library's copy, parsed as SVG and only drawn to a canvas
  'web/overlay/shot.js': ['src=${'], // a saved photo's address, built by fusen
  'web/overlay/reading.js': ['DOMParser'], // the page's own file, parsed only to read its text; none of it is shown
};

function scriptsIn(folder) {
  return fs
    .readdirSync(path.join(ROOT, folder))
    .filter((name) => name.endsWith('.js'))
    .map((name) => `${folder}/${name}`);
}

const sinksIn = (file) =>
  fs
    .readFileSync(path.join(ROOT, file), 'utf8')
    .matchAll(SINK)
    .map((match) => match[0])
    .toArray();

test('scripts hand the browser markup or an address only where it is known to be safe', () => {
  const found = {};
  const files = FOLDERS.flatMap((folder) => scriptsIn(folder));
  for (const file of files) {
    const sinks = sinksIn(file);
    if (sinks.length > 0) {
      found[file] = sinks;
    }
  }
  assert.deepEqual(found, KNOWN);
});

test('the only markup fusen writes itself is its stylesheet', () => {
  const host = fs.readFileSync(path.join(ROOT, 'web/overlay/host.js'), 'utf8');
  assert.match(host, /shadow\.innerHTML = `<style>\$\{SHADOW_CSS\}<\/style><div class="ui"><\/div>`;/);
});

test("a gist's page gets no origin and can't move the viewer", () => {
  const viewer = fs.readFileSync(path.join(ROOT, 'web/viewer/viewer.js'), 'utf8');
  const sandbox = /const SANDBOX = '([^']*)';/.exec(viewer)?.[1] ?? '';
  assert.ok(sandbox.split(' ').includes('allow-scripts'), sandbox);
  assert.ok(!/allow-same-origin|allow-top-navigation/.test(sandbox), sandbox);
  assert.ok(viewer.includes('frame.sandbox = SANDBOX;'));
  assert.ok(viewer.indexOf('frame.sandbox = SANDBOX;') < viewer.indexOf('frame.srcdoc ='));
});
