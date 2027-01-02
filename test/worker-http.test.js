import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { keepPrivate, refusal, TOKEN } from '../web/worker/http.js';
import { HttpError } from '../web/worker/rules.js';

const NOTICE = fs.readFileSync(new URL('../web/notice.html', import.meta.url), 'utf8');
const HOSTILE = '"><img src=x onerror=alert(1)></script><script>alert(1)</script>';

test('a dead link shows fixed words, never what the request or the error said', async () => {
  for (const status of [404, 410, 429]) {
    const response = refusal(new HttpError(status, HOSTILE), `/${HOSTILE}`, NOTICE);
    const page = await response.text();
    assert.equal(response.status, status);
    assert.equal(response.headers.get('content-type'), 'text/html; charset=utf-8');
    assert.ok(!page.includes('<img') && !page.includes('alert(1)'), page);
    assert.ok(!page.includes('{{heading}}') && !page.includes('{{line}}'));
  }
});

test("the dead link's own words are escaped", async () => {
  const page = await refusal(new HttpError(404, 'gone'), '/', '<h1>{{heading}}</h1>').text();
  assert.equal(page, "<h1>This link doesn't work</h1>");
  const filled = await refusal(
    new HttpError(410, 'gone'),
    '/',
    '<title>{{heading}}</title><p>{{line}} $& $1</p>',
  ).text();
  assert.equal(filled, '<title>This link has expired</title><p>Ask whoever shared it for a new one. $& $1</p>');
});

test('the API says what went wrong as JSON, not as a page', async () => {
  const response = refusal(new HttpError(400, HOSTILE), '/api/comments', NOTICE);
  assert.match(response.headers.get('content-type'), /^application\/json/);
  assert.deepEqual(await response.json(), { error: HOSTILE });
});

test('answers on a link tell browsers not to guess their type', () => {
  const kept = keepPrivate(Response.json({ error: HOSTILE }, { status: 404 }));
  assert.equal(kept.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(kept.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(kept.status, 404);
});

test('a link is only letters, digits, - and _', () => {
  assert.ok(TOKEN.test('abcDEF123-_abcDEF123'));
  for (const token of [
    HOSTILE,
    'short',
    `${'a'.repeat(20)}"`,
    `${'a'.repeat(20)}<`,
    `${'a'.repeat(20)}\n`,
    `${'a'.repeat(19)}/`,
  ]) {
    assert.ok(!TOKEN.test(token), token);
  }
});

test('a refusal the page handles itself says which it is, as on the laptop', async () => {
  const taken = new HttpError(409, 'this message has a photo already', { code: 'taken' });
  const response = refusal(taken, '/api/comments/c_1/photo', '');
  assert.deepEqual(await response.json(), { error: 'this message has a photo already', code: 'taken' });
});
