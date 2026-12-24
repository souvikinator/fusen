import assert from 'node:assert/strict';
import { test } from 'node:test';
import { initial } from '../web/overlay/util.js';

test('an avatar shows the first letter of a name, or the whole emoji it starts with', () => {
  assert.equal(initial('maya'), 'M');
  assert.equal(initial('🦊 Fox'), '🦊');
  assert.equal(initial('élodie'), 'É');
  assert.equal(initial(''), '');
});
