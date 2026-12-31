import assert from 'node:assert/strict';
import { test } from 'node:test';
import { writtenBy } from '../web/overlay/changes.js';

// A page of elements one inside the other as given, each knowing its page.
function pageOf(...children) {
  const root = {};
  const own = (element) => {
    Object.assign(element, { ownerDocument: root });
    for (const child of element.children) {
      own(child);
    }
    return element;
  };
  const within = (element) => [element, ...element.children.flatMap((child) => within(child))];
  const body = own({ children });
  root.body = Object.assign(body, { querySelectorAll: () => within(body).slice(1) });
  root.documentElement = { ownerDocument: root, children: [body] };
  return root;
}

const part = (...children) => ({ children });

test('a page without scripts has what it loaded with, and nothing that came after', () => {
  const [intro, item] = [part(), part()];
  const list = part(item);
  const page = pageOf(intro, list);
  const isWritten = writtenBy(page, []);
  const helper = { ownerDocument: page, children: [] };
  page.body.children.push(helper);
  const told = [page.body, intro, list, item, helper].map((element) => isWritten(element));
  assert.deepEqual(told, [true, true, true, true, false]);
});

test('a page with scripts has the elements in the places its file names', () => {
  const [drawn, word] = [part(), part()];
  const intro = part(word);
  const page = pageOf(drawn, intro);
  const isWritten = writtenBy(page, [0, 1, [1, 2, [0, 3]]]);
  const told = [page.body, drawn, intro, word].map((element) => isWritten(element));
  assert.deepEqual(told, [true, false, true, true]);
});

test('the root of a page is its own, with scripts or without', () => {
  const page = pageOf(part());
  assert.equal(writtenBy(page, [])(page.documentElement), true);
  assert.equal(writtenBy(page, [0, 1])(page.documentElement), true);
});

test('what a framed page holds is that page’s own', () => {
  const page = pageOf(part());
  const framed = { ownerDocument: {}, children: [] };
  assert.equal(writtenBy(page, [])(framed), true);
  assert.equal(writtenBy(page, [0, 1])(framed), true);
});
