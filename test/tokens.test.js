import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { DARK, declarations, LIGHT } from '../web/overlay/tokens.js';

test('a palette becomes CSS custom properties', () => {
  assert.equal(declarations({ card: '#fff', 'red-strong': '#d2401f' }), '--card: #fff; --red-strong: #d2401f;');
});

test('dark only lists what differs from light', () => {
  for (const [name, value] of Object.entries(DARK)) {
    assert.ok(Object.hasOwn(LIGHT, name), `${name} is in dark but not light`);
    assert.notEqual(value, LIGHT[name], `${name} is the same in dark and light`);
  }
});

test('the gist viewer uses the palette it cannot import', async () => {
  const page = await readFile(new URL('../web/viewer/index.html', import.meta.url), 'utf8');
  assert.ok(page.includes(`color: ${LIGHT.ink};`));
  assert.ok(page.includes('background: #fff;'));
  assert.equal(LIGHT.card, '#ffffff');
});
