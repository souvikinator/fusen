// What the Worker stores of its pages, and when it goes.
import limits from '../overlay/limits.js';
import { cleanAgent, cleanPeople, messagesIn, namedBlobs } from './rules.js';

const WAITING_MS = limits.waitingDays * 24 * 3600 * 1000;

const rows = (sql, query, ...bindings) => sql.exec(query, ...bindings).toArray();

export function inboxOf(sql, pageId) {
  const list = rows(sql, 'SELECT entry FROM inbox WHERE page_id = ? ORDER BY first_rev', pageId);
  return list.map((row) => JSON.parse(row.entry));
}

export function placesOf(sql, pageId) {
  const list = rows(sql, 'SELECT comment_id, place FROM places WHERE page_id = ?', pageId);
  return Object.fromEntries(list.map((row) => [row.comment_id, JSON.parse(row.place)]));
}

export function blobIds(sql, pageId) {
  const ids = { readings: [], photos: [] };
  for (const { kind, id } of rows(sql, 'SELECT kind, id FROM blobs WHERE page_id = ?', pageId)) {
    ids[kind].push(id);
  }
  return ids;
}

export function dropUnnamedBlobs(sql, pageId) {
  const [page] = rows(sql, 'SELECT threads FROM pages WHERE id = ?', pageId);
  const entries = inboxOf(sql, pageId);
  const named = namedBlobs(
    [...messagesIn(page ? JSON.parse(page.threads) : []), ...entries],
    [...Object.values(placesOf(sql, pageId)), ...entries.flatMap((entry) => entry.place ?? [])],
  );
  const kept = Object.entries(blobIds(sql, pageId));
  const unnamed = kept.flatMap(([kind, ids]) => ids.filter((id) => !named[kind].includes(id)).map((id) => [kind, id]));
  for (const [kind, id] of unnamed) {
    sql.exec('DELETE FROM blobs WHERE page_id = ? AND kind = ? AND id = ?', pageId, kind, id);
  }
}

// A page's lists are taken only when every blob they name is here, so nobody is told of one they can't get.
export function hasBlobs(sql, pageId, threads, places) {
  const kept = blobIds(sql, pageId);
  const named = namedBlobs(messagesIn(threads), Object.values(places));
  return Object.entries(named).every(([kind, ids]) => ids.every((id) => kept[kind].includes(id)));
}

// Call inside a transaction, once the page's threads are stored.
export function keepPlaces(sql, pageId, places) {
  sql.exec('DELETE FROM places WHERE page_id = ?', pageId);
  for (const [commentId, place] of Object.entries(places)) {
    const row = JSON.stringify(place);
    sql.exec('INSERT INTO places (page_id, comment_id, place) VALUES (?, ?, ?)', pageId, commentId, row);
  }
}

// False when a blob they name is missing: then nothing of them is taken.
function hasTakenLists(sql, pageId, threads, places) {
  if (!hasBlobs(sql, pageId, threads, places)) {
    return false;
  }
  const list = JSON.stringify(threads);
  sql.exec('UPDATE pages SET threads = ?, revision = revision + 1 WHERE id = ?', list, pageId);
  keepPlaces(sql, pageId, places);
  dropUnnamedBlobs(sql, pageId);
  return true;
}

// Stores what the laptop says of its live pages. Call inside a transaction. Returns the pages whose lists were taken
// or lack a file, and those whose people or agent changed.
export function takeNews(sql, { threads, places, people, agents }, now) {
  const ofLive = (sent) => Object.entries(sent ?? {}).filter(([pageId]) => isLive(sql, pageId, now));
  // A list's files are sent ahead of it, so they are here even when it is ignored.
  const ignored = Object.keys(threads ?? {}).filter((pageId) => !isLive(sql, pageId, now));
  for (const pageId of ignored) {
    dropUnnamedBlobs(sql, pageId);
  }
  const taken = [];
  const missing = [];
  const lists = ofLive(threads);
  for (const [pageId, list] of lists) {
    (hasTakenLists(sql, pageId, list, places[pageId]) ? taken : missing).push(pageId);
  }
  const moved = ofLive(people);
  for (const [pageId, list] of moved) {
    const row = JSON.stringify(cleanPeople(list));
    sql.exec('INSERT OR REPLACE INTO people (page_id, list) VALUES (?, ?)', pageId, row);
  }
  const turned = ofLive(agents);
  for (const [pageId, agent] of turned) {
    const row = JSON.stringify(cleanAgent(agent));
    sql.exec('INSERT OR REPLACE INTO agents (page_id, agent) VALUES (?, ?)', pageId, row);
  }
  return { taken, missing, moved: moved.map(([pageId]) => pageId), turned: turned.map(([pageId]) => pageId) };
}

export function deletePage(sql, pageId) {
  sql.exec('DELETE FROM pages WHERE id = ?', pageId);
  sql.exec('DELETE FROM files WHERE page_id = ?', pageId);
  sql.exec('DELETE FROM inbox WHERE page_id = ?', pageId);
  sql.exec('DELETE FROM phones WHERE page_id = ?', pageId);
  sql.exec('DELETE FROM replaced_phones WHERE page_id = ?', pageId);
  sql.exec('DELETE FROM people WHERE page_id = ?', pageId);
  sql.exec('DELETE FROM agents WHERE page_id = ?', pageId);
  sql.exec('DELETE FROM blobs WHERE page_id = ?', pageId);
  sql.exec('DELETE FROM places WHERE page_id = ?', pageId);
}

export function isLive(sql, pageId, now) {
  const query = 'SELECT id FROM pages WHERE id = ? AND (expires_at IS NULL OR expires_at > ?)';
  return rows(sql, query, pageId, now).length > 0;
}

// The copy goes. The row stays for the waiting time, so the link can say it expired.
function emptyPage(sql, pageId) {
  sql.exec(`UPDATE pages SET title = '', threads = '[]' WHERE id = ?`, pageId);
  sql.exec('DELETE FROM files WHERE page_id = ?', pageId);
  sql.exec('DELETE FROM places WHERE page_id = ?', pageId);
  sql.exec('DELETE FROM phones WHERE page_id = ?', pageId);
  sql.exec('DELETE FROM replaced_phones WHERE page_id = ?', pageId);
  sql.exec('DELETE FROM people WHERE page_id = ?', pageId);
  sql.exec('DELETE FROM agents WHERE page_id = ?', pageId);
  dropUnnamedBlobs(sql, pageId);
}

// Does everything that is due. An expired page is emptied of all but the comments that wait for the laptop, with what
// they name, and is deleted when its waiting time is over. Safe to run again. Returns the pages whose links have ended.
export function cleanUp(sql, now) {
  const ended = rows(sql, 'SELECT id, expires_at FROM pages WHERE expires_at <= ?', now);
  for (const page of ended) {
    (now < page.expires_at + WAITING_MS ? emptyPage : deletePage)(sql, page.id);
  }
  return ended.map((page) => page.id);
}

// When cleanUp next has something to do, or null. A page with no files left is emptied: only its waiting time runs.
export function nextDue(sql) {
  const [next] = rows(
    sql,
    `SELECT MIN(CASE WHEN id IN (SELECT page_id FROM files) THEN expires_at ELSE expires_at + ? END) AS at
     FROM pages WHERE expires_at IS NOT NULL`,
    WAITING_MS,
  );
  return next.at;
}
