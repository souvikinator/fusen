import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startsOf } from '../web/overlay/search.js';

// Every text of these letters, up to this many of them.
function textsOf(letters, length) {
  if (length === 0) {
    return [''];
  }
  const shorter = textsOf(letters, length - 1);
  return ['', ...letters.flatMap((letter) => shorter.map((text) => letter + text))];
}

function plainStartsOf(words, text) {
  const starts = [];
  for (let start = text.indexOf(words); start !== -1; start = text.indexOf(words, start + 1)) {
    starts.push(start);
  }
  return starts;
}

test('words are found in every place a plain search finds them, also where places overlap', () => {
  const texts = textsOf(['a', 'b'], 9);
  const [, ...wanted] = textsOf(['a', 'b'], 5);
  for (const words of wanted) {
    for (const text of texts) {
      assert.deepEqual(startsOf(words, text), plainStartsOf(words, text), `${words} in ${text}`);
    }
  }
});

test('a run of items is found in a list', () => {
  assert.deepEqual(startsOf(['bar', 'bar'], ['bar', 'bar', 'bar', 'dot', 'bar', 'bar']), [0, 1, 4]);
  assert.deepEqual(startsOf(['bar', 'dot'], ['dot', 'bar']), []);
});

test('words longer than what is looked for at first are found too', () => {
  const words = 'abcdefghabcdefgx';
  assert.deepEqual(startsOf(words, `abcdefgh${words}${words}abcdefgh`), [8, 24]);
  assert.deepEqual(startsOf(words, 'abcdefghabcdefgh'), []);
});
