import sqlite3InitModule from '@sqlite.org/sqlite-wasm';

const sqlite3 = await sqlite3InitModule();

// A database in memory that answers as a Durable Object's `sql` does.
export function newSql() {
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
