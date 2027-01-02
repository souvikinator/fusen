const NUMBERS = 'CREATE TABLE IF NOT EXISTS numbers (name TEXT PRIMARY KEY, value INTEGER NOT NULL)';

// Append only: never edit a step or drop what the previous release reads, since a rollback keeps the tables.
export const STEPS = [
  (sql) => {
    sql.exec(`
      CREATE TABLE IF NOT EXISTS pages (
        id TEXT PRIMARY KEY,
        token TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        version INTEGER NOT NULL,
        published_at TEXT NOT NULL,
        expires_at INTEGER,
        shell_policy TEXT NOT NULL,
        content_policy TEXT NOT NULL,
        threads TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS files (
        page_id TEXT NOT NULL,
        name TEXT NOT NULL,
        part INTEGER NOT NULL,
        data BLOB NOT NULL,
        PRIMARY KEY (page_id, name, part)
      );
      CREATE TABLE IF NOT EXISTS inbox (
        id TEXT PRIMARY KEY,
        page_id TEXT NOT NULL,
        first_rev INTEGER NOT NULL, -- the number it first came in under: its place in line
        rev INTEGER NOT NULL, -- the number of its latest change: what fusen acknowledges
        entry TEXT NOT NULL
      );
      -- A page's phone link ("Open on my phone" in fusen): the hash of its code, and the one device
      -- (a guest id) that opened it and is the owner there.
      CREATE TABLE IF NOT EXISTS phones (page_id TEXT PRIMARY KEY, code_hash TEXT NOT NULL, device TEXT);
      -- Who has each page open on the owner's laptop (the owner, and guests on the wifi link), as
      -- fusen last said. It goes when fusen hangs up.
      CREATE TABLE IF NOT EXISTS people (page_id TEXT PRIMARY KEY, list TEXT NOT NULL);
      -- How each page's agent session is on the laptop, as fusen last said, for the owner's phone. It
      -- goes when fusen hangs up.
      CREATE TABLE IF NOT EXISTS agents (page_id TEXT PRIMARY KEY, agent TEXT NOT NULL);
    `);
    sql.exec(
      `INSERT OR IGNORE INTO numbers (name, value) VALUES ('instance', ?)`,
      crypto.getRandomValues(new Uint32Array(1))[0],
    );
  },
  (sql) => {
    sql.exec(`
      -- Devices whose phone link a new code replaced, so the old phone says so instead of quietly turning into a
      -- guest. A row goes when that device opens a code again, or when the page's phone link is turned off.
      CREATE TABLE IF NOT EXISTS replaced_phones (
        page_id TEXT NOT NULL,
        device TEXT NOT NULL,
        PRIMARY KEY (page_id, device)
      );
    `);
  },
  (sql) => {
    sql.exec(`
      -- The state of the page's source that the published copy was packed from: a guest's place is kept on no other.
      ALTER TABLE pages ADD COLUMN source TEXT NOT NULL DEFAULT '';
      -- The readings and photos that places and messages name, each by the sha256 of its bytes.
      CREATE TABLE IF NOT EXISTS blobs (
        page_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        id TEXT NOT NULL,
        data BLOB NOT NULL,
        PRIMARY KEY (page_id, kind, id)
      );
      -- Where the pins are on the published copy, one row per comment.
      CREATE TABLE IF NOT EXISTS places (
        page_id TEXT NOT NULL,
        comment_id TEXT NOT NULL,
        place TEXT NOT NULL,
        PRIMARY KEY (page_id, comment_id)
      );
    `);
  },
  (sql) => {
    // Earlier releases kept what a sync said of pages they no longer had.
    sql.exec('DELETE FROM people WHERE page_id NOT IN (SELECT id FROM pages)');
    sql.exec('DELETE FROM agents WHERE page_id NOT IN (SELECT id FROM pages)');
  },
  (sql) => {
    // The fingerprint of the reading that the file of the copy's source gives, for the tabs on the link.
    sql.exec(`ALTER TABLE pages ADD COLUMN file_check TEXT NOT NULL DEFAULT ''`);
  },
];

export function migrate(sql, steps = STEPS) {
  sql.exec(NUMBERS);
  const [row] = sql.exec(`SELECT value FROM numbers WHERE name = 'schema'`).toArray();
  const version = row?.value ?? 0;
  if (version >= steps.length) {
    return;
  }
  for (const step of steps.slice(version)) {
    step(sql);
  }
  sql.exec(`INSERT OR REPLACE INTO numbers (name, value) VALUES ('schema', ?)`, steps.length);
}
