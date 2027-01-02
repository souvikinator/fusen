import assert from 'node:assert/strict';
import { test } from 'node:test';
import { asTravelling, checkOfCopy, fingerprintOf, piecesIfNamed } from '../web/overlay/reading.js';

const PIECES = [
  ['Total', false, false],
  ['<img:chart>', true, false],
];

test('pieces with the fingerprint of their state’s check are named, not sent', () => {
  const travelling = asTravelling(PIECES, fingerprintOf(structuredClone(PIECES)));
  assert.deepEqual(Object.keys(travelling), ['file']);
  assert.deepEqual(piecesIfNamed(PIECES, travelling.file), PIECES);
});

test('pieces that differ from the file’s in any item are sent, and all are where there is no check', () => {
  const others = [
    [['Total', false, true], PIECES[1]],
    [['Totals', false, false], PIECES[1]],
    [['Total', true, false], PIECES[1]],
    [PIECES[0]],
  ];
  for (const ofFile of others) {
    assert.deepEqual(asTravelling(PIECES, fingerprintOf(ofFile)), { reading: PIECES });
  }
  for (const none of [undefined, null]) {
    assert.deepEqual(asTravelling(PIECES, none), { reading: PIECES });
  }
});

test('a link has the check of the state its copy came from, and of no other', () => {
  const copy = { source: 'one', fileCheck: '1x2y' };
  assert.equal(checkOfCopy(copy, 'one'), '1x2y');
  assert.equal(checkOfCopy(copy, 'two'), undefined);
  assert.equal(checkOfCopy({ source: 'one' }, 'one'), undefined, 'a copy published without one');
});

test('what a file gives is not the reading of a place that names other pieces, nor is no file', () => {
  const { file } = asTravelling(PIECES, fingerprintOf(PIECES));
  assert.equal(piecesIfNamed([PIECES[0]], file), null);
  assert.equal(piecesIfNamed(null, file), null);
});
