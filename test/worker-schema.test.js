import assert from 'node:assert/strict';
import { test } from 'node:test';
import sqlite3InitModule from '@sqlite.org/sqlite-wasm';
import { migrate } from '../web/worker/schema.js';

const sqlite3 = await sqlite3InitModule();

function newSql() {
  const db = new sqlite3.oo1.DB(':memory:');
  return {
    exec(query, ...bindings) {
      if (bindings.length === 0 && !/^\s*SELECT/i.test(query)) {
        db.exec(query);
        return { toArray: () => [] };
      }
      const rows = db.selectObjects(query, bindings);
      return { toArray: () => rows };
    },
  };
}

const rows = (sql, query, ...bindings) => sql.exec(query, ...bindings).toArray();
const tables = (sql) =>
  rows(sql, `SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`).map((row) => row.name);
const number = (sql, name) => sql.exec('SELECT value FROM numbers WHERE name = ?', name).toArray()[0]?.value;

const noting = (ran, name) => () => {
  ran.push(name);
};

const BEFORE_VERSIONING = `
  CREATE TABLE pages (id TEXT PRIMARY KEY, token TEXT NOT NULL UNIQUE, title TEXT NOT NULL, version INTEGER NOT NULL,
    published_at TEXT NOT NULL, expires_at INTEGER, shell_policy TEXT NOT NULL, content_policy TEXT NOT NULL,
    threads TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE files (page_id TEXT NOT NULL, name TEXT NOT NULL, part INTEGER NOT NULL, data BLOB NOT NULL,
    PRIMARY KEY (page_id, name, part));
  CREATE TABLE inbox (id TEXT PRIMARY KEY, page_id TEXT NOT NULL, first_rev INTEGER NOT NULL, rev INTEGER NOT NULL,
    entry TEXT NOT NULL);
  CREATE TABLE numbers (name TEXT PRIMARY KEY, value INTEGER NOT NULL);
  CREATE TABLE phones (page_id TEXT PRIMARY KEY, code_hash TEXT NOT NULL, device TEXT);
  CREATE TABLE people (page_id TEXT PRIMARY KEY, list TEXT NOT NULL);
  CREATE TABLE agents (page_id TEXT PRIMARY KEY, agent TEXT NOT NULL);
  INSERT INTO numbers (name, value) VALUES ('instance', 77), ('rev', 5);
  INSERT INTO pages VALUES ('p1', 'tok', 'Title', 1, 'now', NULL, '{}', '{}', '[]', 3);
`;

test('an empty database gets every table and the newest version', () => {
  const sql = newSql();
  migrate(sql);
  assert.deepEqual(tables(sql), [
    'agents',
    'blobs',
    'files',
    'inbox',
    'numbers',
    'pages',
    'people',
    'phones',
    'places',
    'replaced_phones',
  ]);
  assert.equal(number(sql, 'schema'), 3);
  assert.ok(number(sql, 'instance') >= 0);
});

test('a Worker from before versioning keeps its rows and gets a version', () => {
  const sql = newSql();
  sql.exec(BEFORE_VERSIONING);
  migrate(sql);
  assert.equal(number(sql, 'schema'), 3);
  assert.equal(number(sql, 'instance'), 77);
  assert.equal(number(sql, 'rev'), 5);
  assert.equal(sql.exec('SELECT title FROM pages WHERE id = ?', 'p1').toArray()[0].title, 'Title');
});

test('a Worker from the release before gets the replaced phones table and keeps its phone links', () => {
  const sql = newSql();
  sql.exec(BEFORE_VERSIONING);
  sql.exec(
    `INSERT INTO phones VALUES ('p1', 'hash', 'device'); INSERT INTO numbers (name, value) VALUES ('schema', 1);`,
  );
  migrate(sql);
  assert.equal(number(sql, 'schema'), 3);
  assert.ok(tables(sql).includes('replaced_phones'));
  assert.equal(rows(sql, 'SELECT device FROM phones WHERE page_id = ?', 'p1')[0].device, 'device');
});

test('a Worker from the release before keeps its pages, which have no copy to place anything on', () => {
  const sql = newSql();
  sql.exec(BEFORE_VERSIONING);
  sql.exec(`INSERT INTO numbers (name, value) VALUES ('schema', 2);
    CREATE TABLE replaced_phones (page_id TEXT NOT NULL, device TEXT NOT NULL, PRIMARY KEY (page_id, device));`);
  migrate(sql);
  assert.equal(number(sql, 'schema'), 3);
  assert.deepEqual({ ...rows(sql, 'SELECT title, source FROM pages')[0] }, { title: 'Title', source: '' });
  assert.ok(tables(sql).includes('blobs') && tables(sql).includes('places'));
});

test('a current database runs nothing', () => {
  const sql = newSql();
  migrate(sql);
  const ran = [];
  migrate(sql, [noting(ran, 'one')]);
  assert.deepEqual(ran, []);
  assert.equal(number(sql, 'schema'), 3);
});

test('steps run once and in order, and the version follows them', () => {
  const sql = newSql();
  const ran = [];
  const steps = [noting(ran, 1), noting(ran, 2), noting(ran, 3)];
  migrate(sql, steps.slice(0, 1));
  migrate(sql, steps);
  migrate(sql, steps);
  assert.deepEqual(ran, [1, 2, 3]);
  assert.equal(number(sql, 'schema'), 3);
});

test('a step gets the database to change', () => {
  const sql = newSql();
  migrate(sql, [(db) => db.exec('CREATE TABLE extra (id TEXT)')]);
  assert.ok(tables(sql).includes('extra'));
});

test('a higher stored version runs nothing and keeps its number', () => {
  const sql = newSql();
  migrate(sql, [noting([], 1), noting([], 2), noting([], 3)]);
  const ran = [];
  migrate(sql, [noting(ran, 1)]);
  assert.deepEqual(ran, []);
  assert.equal(number(sql, 'schema'), 3);
});
