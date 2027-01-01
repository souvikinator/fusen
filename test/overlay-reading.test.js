import assert from 'node:assert/strict';
import { test } from 'node:test';
import { asTravelling, piecesIfNamed } from '../web/overlay/reading.js';

const PIECES = [
  ['Total', false, false],
  ['<img:chart>', true, false],
];

test('pieces the file gives are named, not sent', () => {
  const travelling = asTravelling(PIECES, structuredClone(PIECES));
  assert.deepEqual(Object.keys(travelling), ['file']);
  assert.deepEqual(piecesIfNamed(PIECES, travelling.file), PIECES);
});

test('pieces that differ from the file’s in any item are sent', () => {
  const others = [
    [['Total', false, true], PIECES[1]],
    [['Totals', false, false], PIECES[1]],
    [['Total', true, false], PIECES[1]],
    [PIECES[0]],
    [...PIECES, ['more', false, false]],
    null,
  ];
  for (const fromFile of others) {
    assert.deepEqual(asTravelling(PIECES, fromFile), { reading: PIECES });
  }
});

test('what a file gives is not the reading of a place that names other pieces, nor is no file', () => {
  const { file } = asTravelling(PIECES, PIECES);
  assert.equal(piecesIfNamed([PIECES[0]], file), null);
  assert.equal(piecesIfNamed(null, file), null);
});
