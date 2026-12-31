import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanUp, nextDue, takeNews } from '../web/worker/pages.js';
import { migrate } from '../web/worker/schema.js';
import { newSql } from './sqlite.js';

const NOW = Date.parse('2027-01-01T12:00:00Z');
const WAITING = 30 * 24 * 3600 * 1000;
const PAGE_TABLES = ['files', 'inbox', 'phones', 'replaced_phones', 'people', 'agents', 'blobs', 'places'];

const rows = (sql, query, ...bindings) => sql.exec(query, ...bindings).toArray();

function newPages() {
  const sql = newSql();
  migrate(sql);
  return sql;
}

// A published page with a row in every table but the inbox, and the blobs its own thread and place name.
function publish(sql, id, expiresAt) {
  const threads = [{ id: 'c_1', photo: { id: 'own-photo' }, replies: [] }];
  sql.exec(
    `INSERT INTO pages (id, token, title, version, published_at, expires_at, shell_policy, content_policy, threads)
     VALUES (?, ?, 'Plan', 1, 'then', ?, 'p', 'p', ?)`,
    id,
    `token-${id}`,
    expiresAt,
    JSON.stringify(threads),
  );
  sql.exec(`INSERT INTO files (page_id, name, part, data) VALUES (?, 'shell', 0, 'x')`, id);
  sql.exec(`INSERT INTO places (page_id, comment_id, place) VALUES (?, 'c_1', '{"reading":"own-reading"}')`, id);
  sql.exec(`INSERT INTO phones (page_id, code_hash, device) VALUES (?, 'hash', 'device')`, id);
  sql.exec(`INSERT INTO replaced_phones (page_id, device) VALUES (?, 'old')`, id);
  sql.exec(`INSERT INTO people (page_id, list) VALUES (?, '[]')`, id);
  sql.exec(`INSERT INTO agents (page_id, agent) VALUES (?, '{}')`, id);
  keep(sql, id, 'photos', 'own-photo');
  keep(sql, id, 'readings', 'own-reading');
}

function keep(sql, pageId, kind, id) {
  sql.exec(`INSERT INTO blobs (page_id, kind, id, data) VALUES (?, ?, ?, 'x')`, pageId, kind, id);
}

// A guest's comment with a place, and the photo that followed it, as they wait for the laptop.
function leave(sql, pageId) {
  const entries = [
    { id: `c_new-${pageId}`, pageId, place: { reading: 'new-reading' } },
    { id: `x_new-${pageId}`, pageId, kind: 'photo', photo: { id: 'new-photo' } },
  ];
  for (const [rev, entry] of entries.entries()) {
    sql.exec(
      'INSERT INTO inbox (id, page_id, first_rev, rev, entry) VALUES (?, ?, ?, ?, ?)',
      entry.id,
      pageId,
      rev,
      rev,
      JSON.stringify(entry),
    );
  }
  keep(sql, pageId, 'readings', 'new-reading');
  keep(sql, pageId, 'photos', 'new-photo');
}

// What is stored of one page: how many rows in each table that has any, and the ids of its blobs.
function kept(sql, pageId) {
  const found = {};
  if (rows(sql, 'SELECT id FROM pages WHERE id = ?', pageId).length > 0) {
    found.page = 1;
  }
  for (const table of PAGE_TABLES) {
    const list = rows(sql, `SELECT * FROM ${table} WHERE page_id = ?`, pageId);
    if (list.length > 0) {
      found[table] =
        table === 'blobs' ? list.map((row) => row.id).toSorted((one, other) => one.localeCompare(other)) : list.length;
    }
  }
  return found;
}

const ROW_ONLY = { page: 1 };
const WAITING_ONLY = { page: 1, inbox: 2, blobs: ['new-photo', 'new-reading'] };

test('a page that has not expired is left as it is', () => {
  const sql = newPages();
  publish(sql, 'p_1', NOW + 1);
  publish(sql, 'p_2', null);
  const before = [kept(sql, 'p_1'), kept(sql, 'p_2')];
  assert.deepEqual(cleanUp(sql, NOW), []);
  assert.deepEqual([kept(sql, 'p_1'), kept(sql, 'p_2')], before);
});

test('at expiry, with nothing waiting, only the row is left', () => {
  const sql = newPages();
  publish(sql, 'p_1', NOW);
  assert.deepEqual(cleanUp(sql, NOW), ['p_1']);
  assert.deepEqual(kept(sql, 'p_1'), ROW_ONLY);
  const [page] = rows(sql, 'SELECT title, threads FROM pages');
  assert.deepEqual({ ...page }, { title: '', threads: '[]' });
});

test('at expiry only the waiting comments and what they name are left', () => {
  const sql = newPages();
  publish(sql, 'p_1', NOW);
  leave(sql, 'p_1');
  assert.deepEqual(cleanUp(sql, NOW), ['p_1']);
  assert.deepEqual(kept(sql, 'p_1'), WAITING_ONLY);
});

test('waiting comments are kept for the waiting time and no longer', () => {
  const sql = newPages();
  publish(sql, 'p_1', NOW);
  leave(sql, 'p_1');
  cleanUp(sql, NOW + WAITING - 1);
  assert.deepEqual(kept(sql, 'p_1'), WAITING_ONLY);
  cleanUp(sql, NOW + WAITING);
  assert.deepEqual(kept(sql, 'p_1'), {});
});

test('once its waiting comments are collected their files go, and the row stays', () => {
  const sql = newPages();
  publish(sql, 'p_1', NOW);
  leave(sql, 'p_1');
  cleanUp(sql, NOW);
  sql.exec('DELETE FROM inbox');
  cleanUp(sql, NOW + 1);
  assert.deepEqual(kept(sql, 'p_1'), ROW_ONLY);
});

test('at the end of the waiting time nothing is left, with or without a comment waiting', () => {
  const sql = newPages();
  publish(sql, 'p_1', NOW);
  publish(sql, 'p_2', NOW);
  leave(sql, 'p_2');
  cleanUp(sql, NOW + WAITING);
  assert.deepEqual([kept(sql, 'p_1'), kept(sql, 'p_2')], [{}, {}]);
});

// What the laptop says of one page, with a list that names a photo.
const saying = (pageId) => ({
  threads: { [pageId]: [{ id: 'c_1', photo: { id: 'own-photo' }, replies: [] }] },
  places: { [pageId]: {} },
  people: { [pageId]: [] },
  agents: { [pageId]: { state: 'offline' } },
});

const NOTHING_TAKEN = { taken: [], missing: [], moved: [], turned: [] };

test('a sync stores what it says of a live page', () => {
  const sql = newPages();
  publish(sql, 'p_1', NOW + 1);
  const news = takeNews(sql, saying('p_1'), NOW);
  assert.deepEqual(news, { taken: ['p_1'], missing: [], moved: ['p_1'], turned: ['p_1'] });
});

test('a sync changes nothing of an ended page, and names it neither taken nor missing', () => {
  const sql = newPages();
  publish(sql, 'p_1', NOW);
  cleanUp(sql, NOW);
  keep(sql, 'p_1', 'photos', 'own-photo');
  assert.deepEqual(takeNews(sql, saying('p_1'), NOW), NOTHING_TAKEN);
  assert.deepEqual(kept(sql, 'p_1'), ROW_ONLY);
  assert.equal(rows(sql, 'SELECT threads FROM pages')[0].threads, '[]');
});

test('a sync stores nothing of a page the Worker does not have, not even the files sent for it', () => {
  const sql = newPages();
  keep(sql, 'p_gone', 'photos', 'own-photo');
  assert.deepEqual(takeNews(sql, saying('p_gone'), NOW), NOTHING_TAKEN);
  assert.deepEqual(kept(sql, 'p_gone'), {});
});

test('a second clean-up changes nothing more', () => {
  const sql = newPages();
  publish(sql, 'p_1', NOW);
  leave(sql, 'p_1');
  publish(sql, 'p_2', NOW);
  cleanUp(sql, NOW);
  const after = [kept(sql, 'p_1'), kept(sql, 'p_2'), nextDue(sql)];
  cleanUp(sql, NOW);
  assert.deepEqual([kept(sql, 'p_1'), kept(sql, 'p_2'), nextDue(sql)], after);
});

test('the next alarm is for the earliest moment something is due', () => {
  const sql = newPages();
  assert.equal(nextDue(sql), null);
  publish(sql, 'p_never', null);
  assert.equal(nextDue(sql), null);
  publish(sql, 'p_later', NOW + 2 * WAITING);
  publish(sql, 'p_soon', NOW + 5);
  assert.equal(nextDue(sql), NOW + 5);
  leave(sql, 'p_soon');
  cleanUp(sql, NOW + 5);
  assert.equal(nextDue(sql), NOW + 5 + WAITING, 'the end of the waiting time');
  cleanUp(sql, NOW + 5 + WAITING);
  assert.equal(nextDue(sql), NOW + 2 * WAITING);
  cleanUp(sql, NOW + 2 * WAITING);
  assert.equal(nextDue(sql), NOW + 3 * WAITING);
  cleanUp(sql, NOW + 3 * WAITING);
  assert.equal(nextDue(sql), null);
});

test('a page whose expiry has passed and still has its copy is due at once', () => {
  const sql = newPages();
  publish(sql, 'p_1', NOW - 1000);
  assert.equal(nextDue(sql), NOW - 1000);
});
