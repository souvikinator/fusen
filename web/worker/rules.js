import limits from '../overlay/limits.js';
import { deletionOf } from '../overlay/state.js';

export const LIMITS = {
  requestBytes: 2 * 1024 * 1024,
  ownerRequestBytes: 32 * 1024 * 1024,
};

export const PAGE_LIMITS = limits.page;

export function pageLimits(sent) {
  const given = Object.keys(PAGE_LIMITS).map((name) => [name, sent?.[name]]);
  return Object.fromEntries(given.filter(([, value]) => Number.isSafeInteger(value) && value > 0));
}

export class HttpError extends Error {
  constructor(status, message, options) {
    super(message, options);
    this.name = 'HttpError';
    this.status = status;
    this.code = options?.code;
  }
}

const runes = (text) => [...text].length;

export async function readJson(request, limit = LIMITS.requestBytes) {
  const text = await readText(request, limit);
  let body;
  try {
    body = JSON.parse(text);
  } catch (error) {
    throw new HttpError(400, 'invalid json', { cause: error });
  }
  if (typeof body !== 'object' || body === null) {
    throw new HttpError(400, 'invalid json');
  }
  return body;
}

async function readText(request, limit) {
  const body = await readBody(request, limit);
  return body.text();
}

export async function readBytes(request, limit) {
  const body = await readBody(request, limit);
  return new Uint8Array(await body.arrayBuffer());
}

// Refuses a body as soon as it passes the limit, without reading the rest.
async function readBody(request, limit) {
  if (request.body === null) {
    return new Blob([]);
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request.body) {
    size += chunk.byteLength;
    if (size > limit) {
      throw new HttpError(413, 'body too large');
    }
    chunks.push(chunk);
  }
  return new Blob(chunks);
}

// Guest rules here must match internal/server/guest_api.go (shared cases: test/rules/guest-*.json).

// Matches Go's plain.IsSpace: \s plus U+0085.
const SPACE = /[\s\u{85}]/u;

function trimSpace(text) {
  let start = 0;
  let end = text.length;
  while (start < end && SPACE.test(text[start])) {
    start += 1;
  }
  while (end > start && SPACE.test(text[end - 1])) {
    end -= 1;
  }
  return text.slice(start, end);
}

export function cleanBody(body) {
  const text = typeof body === 'string' ? trimSpace(body) : '';
  if (text === '') {
    throw new HttpError(400, 'body is required');
  }
  if (runes(text) > limits.commentRunes) {
    throw new HttpError(413, 'comment is too long');
  }
  return text;
}

function isTakenName(name) {
  const seen = name.replaceAll(/[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, '');
  return limits.takenNames.includes(seen.trim().toLowerCase());
}

export function cleanName(name) {
  const text = typeof name === 'string' ? name : '';
  const clean = text.replaceAll(/[\p{Cc}\p{Bidi_Control}]/gu, '');
  const words = clean.split(SPACE).filter(Boolean).join(' ');
  const short = [...words].slice(0, limits.guestNameRunes).join('');
  return short === '' || isTakenName(short) ? 'Guest' : short;
}

const isAbsent = (value) => value === undefined || value === null;
const isFraction = (value) => isAbsent(value) || (typeof value === 'number' && value >= 0 && value <= 1);

export function cleanAnchor(anchor) {
  if (anchor === undefined || anchor === null) {
    return null;
  }
  if (typeof anchor !== 'object' || Array.isArray(anchor)) {
    throw new HttpError(400, 'anchor must be an object of text fields');
  }
  const clean = { ...anchorText(anchor), ...anchorOpens(anchor), ...anchorPoint(anchor), ...anchorNear(anchor) };
  return Object.keys(clean).length > 0 ? clean : null;
}

function anchorText(anchor) {
  const clean = {};
  for (const [field, limit] of Object.entries(limits.anchor)) {
    const value = anchor[field] ?? '';
    if (typeof value !== 'string' || runes(value) > limit) {
      throw new HttpError(400, 'anchor is too long');
    }
    if (value !== '') {
      clean[field] = value;
    }
  }
  return clean;
}

function anchorOpens({ opens }) {
  if (isAbsent(opens)) {
    return {};
  }
  const isUnfit = (selector) =>
    typeof selector !== 'string' || selector === '' || runes(selector) > limits.anchorOpens.runes;
  if (!Array.isArray(opens) || opens.length > limits.anchorOpens.count || opens.some((selector) => isUnfit(selector))) {
    throw new HttpError(400, 'anchor is too long');
  }
  return opens.length > 0 ? { opens } : {};
}

function anchorPoint({ x, y }) {
  if (!isFraction(x) || !isFraction(y)) {
    throw new HttpError(400, 'anchor x and y must be between 0 and 1');
  }
  return { ...(!isAbsent(x) && { x }), ...(!isAbsent(y) && { y }) };
}

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

const isMeasure = (measure) =>
  isObject(measure) &&
  limits.anchorMeasuredFrom.includes(measure.of) &&
  !isAbsent(measure.at) &&
  isFraction(measure.at) &&
  Number.isFinite(measure.by);

const measureOf = ({ of, at, by }) => ({ of, at, by });

function anchorNear({ near }) {
  if (isAbsent(near)) {
    return {};
  }
  const piece = isObject(near) && isObject(near.piece) ? anchorText(near.piece) : {};
  if (Object.keys(piece).length === 0 || !isMeasure(near.across) || !isMeasure(near.down)) {
    throw new HttpError(400, 'anchor near must name a piece and say how far the spot is from it');
  }
  return { near: { piece, across: measureOf(near.across), down: measureOf(near.down) } };
}

const encoder = new TextEncoder();

// How much each kind of blob may hold.
export const BLOB_BYTES = { readings: limits.readingKilobytes * 1024, photos: limits.photoKilobytes * 1024 };

const bytesOf = (value) => encoder.encode(JSON.stringify(value));

const badPlace = () => new HttpError(400, 'a place needs a source and a memory object');

const halfPlace = () => new HttpError(400, 'a place goes with its reading or names its file');

// The place that came with a guest's comment, if one did, with the bytes its reading is kept as, or the file it names.
// Their shape is the overlay's to check, where a place is taken in.
export function placeSent({ place, reading }) {
  if (isAbsent(place) && isAbsent(reading)) {
    return null;
  }
  if (isAbsent(place)) {
    throw halfPlace();
  }
  const { source, memory } = place;
  const file = place.file ?? '';
  if (typeof source !== 'string' || source === '' || typeof file !== 'string') {
    throw badPlace();
  }
  checkMemory(memory);
  if (isAbsent(reading) === (file === '')) {
    throw halfPlace();
  }
  return file === '' ? { source, memory, reading: readingBytes(reading) } : { source, memory, file: namedFile(file) };
}

function namedFile(file) {
  if (encoder.encode(file).length > limits.placeKilobytes * 1024) {
    throw new HttpError(413, 'the place is too long');
  }
  return file;
}

function readingBytes(reading) {
  const bytes = bytesOf(reading);
  if (bytes.length > BLOB_BYTES.readings) {
    throw new HttpError(413, 'the reading is too long');
  }
  if (!Array.isArray(reading)) {
    throw new HttpError(400, 'a reading must be an array');
  }
  return bytes;
}

const isWithinLevels = (levels, value) =>
  !(value instanceof Object) ||
  (levels > 0 && Object.values(value).every((inner) => isWithinLevels(levels - 1, inner)));

function checkMemory(memory) {
  if (!isWithinLevels(limits.placeLevels, memory)) {
    throw badPlace();
  }
  if (memory !== undefined && bytesOf(memory).length > limits.placeKilobytes * 1024) {
    throw new HttpError(413, 'the place is too long');
  }
  if (!isObject(memory)) {
    throw badPlace();
  }
}

const hasAt = (bytes, at, text) => [...text].every((letter, i) => bytes[at + i] === letter.codePointAt(0));

// What an image is by its first bytes, if it is a kind fusen keeps.
export function imageType(bytes) {
  if (bytes.length >= 12 && hasAt(bytes, 0, 'RIFF') && hasAt(bytes, 8, 'WEBP')) {
    return 'image/webp';
  }
  return hasAt(bytes, 0, '\u{FF}\u{D8}\u{FF}') ? 'image/jpeg' : null;
}

function imageOf(base64) {
  if (typeof base64 !== 'string') {
    return new Uint8Array();
  }
  try {
    return Uint8Array.from(atob(base64), (letter) => letter.codePointAt(0));
  } catch (error) {
    throw new HttpError(400, 'invalid json', { cause: error });
  }
}

const badPhoto = () => new HttpError(400, "the photo's numbers are out of range");

// A field left out is 0, as Go reads it.
function shareOf(value) {
  const share = value ?? 0;
  if (typeof share !== 'number' || share < 0 || share > 1) {
    throw badPhoto();
  }
  return share;
}

function boxIn(value) {
  const box = value ?? {};
  if (!isObject(box)) {
    throw badPhoto();
  }
  return { x: shareOf(box.x), y: shareOf(box.y), width: shareOf(box.width), height: shareOf(box.height) };
}

const isSide = (side) => Number.isSafeInteger(side) && side >= 1 && side <= limits.photoSide;

// A photo a guest's tab sent: its image, and what the tab tells about it. Everything comes from the page, which is not
// trusted. It must match checkPhoto in internal/server/photos.go (test/rules/guest-photo.json).
export function photoSent(input) {
  const image = imageOf(input.image);
  if (image.length > BLOB_BYTES.photos) {
    throw new HttpError(413, 'the photo is too big');
  }
  if (!imageType(image)) {
    throw new HttpError(400, 'a photo must be a WebP or JPEG image');
  }
  return { image, facts: photoFacts(input) };
}

// The state of the page a guest's photo is of is the copy's the link shows, whatever the tab says. It must match ofCopy
// in internal/server/photos.go (test/rules/guest-photo-source.json).
export const ofCopy = (facts, source) => ({ ...facts, ...(source && { source }) });

const isKey = (key) => typeof key === 'string' && runes(key) <= limits.photoKeyRunes;

function photoFacts({ width, height, mark, lines, isGap, says }) {
  if (!isSide(width) || !isSide(height)) {
    throw badPhoto();
  }
  const gap = isGap ?? false;
  const said = says ?? '';
  if (typeof gap !== 'boolean' || !isKey(said)) {
    throw badPhoto();
  }
  const boxes = linesIn(lines);
  return {
    width,
    height,
    mark: boxIn(mark),
    ...(boxes.length > 0 && { lines: boxes }),
    ...(gap && { isGap: gap }),
    says: said,
  };
}

function linesIn(value) {
  const lines = value ?? [];
  if (!Array.isArray(lines) || lines.length > limits.photoLines) {
    throw badPhoto();
  }
  return lines.map((line) => boxIn(line));
}

const hex = (bytes) => [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, '0')).join('');

export const newId = (prefix = 'c') => `${prefix}_${hex(crypto.getRandomValues(new Uint8Array(4)))}`;

const byCreated = (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);

export const asGuest = ({ guestId, replies: _replies, ...comment }, viewer) => ({
  ...comment,
  mine: viewer !== '' && guestId === viewer,
});

const asMine = (thread, viewer) => ({
  ...asGuest(thread, viewer),
  replies: thread.replies.map((reply) => asGuest(reply, viewer)),
});

// A change shows what a copy it is ahead of doesn't have, so it waits for a later one. It must match changesOn in
// internal/server/guest_api.go (test/rules/guest-ahead.json).
const changesOn = ({ changes = [], ...thread }, version) => {
  const told = changes
    .filter((change) => !(change.aheadOf >= version))
    .map(({ photo, answer, createdAt }) => ({ photo, ...(answer && { answer }), createdAt }));
  return { ...thread, ...(told.length > 0 && { changes: told }) };
};

export function merge(threads, inbox) {
  const merged = threads.map((thread) => ({ ...thread, replies: [...(thread.replies ?? [])] }));
  for (const entry of inbox) {
    if (entry.kind) {
      act(merged, entry);
    } else if (entry.deleted) {
      deleteBy(merged, entry);
    } else if (!find(merged, entry.id)) {
      add(merged, entry);
    }
  }
  for (const thread of merged) {
    thread.replies.sort(byCreated);
  }
  return merged.toSorted(byCreated);
}

// What a message keeps once it is withdrawn, as on the laptop.
export const WITHDRAWN = { body: '', withdrawn: true, photo: undefined, changes: undefined };

function applyDeletion(merged, found, plan) {
  const { comment, thread } = found;
  if (plan.wholeThread) {
    merged.splice(merged.indexOf(thread), 1);
  } else if (plan.withdraw) {
    Object.assign(comment, WITHDRAWN);
  } else {
    thread.replies = thread.replies.filter((reply) => !plan.remove.includes(reply.id));
  }
}

function deleteBy(merged, entry) {
  const found = find(merged, entry.id);
  const plan = found && deletionOf(asMine(found.thread, entry.guestId), entry.id, 'guest');
  if (plan) {
    applyDeletion(merged, found, plan);
  }
}

function reopened(thread) {
  if (thread.deliveredAt) {
    return 'delivered';
  }
  return thread.sentAt ? 'sent' : 'posted';
}

function reveal(found) {
  const { comment, thread } = found;
  const ask =
    thread.replies.find((reply) => reply.id === comment.askId) ?? (thread.id === comment.askId ? thread : null);
  for (const shown of [comment, thread, ask]) {
    if (shown) {
      shown.private = false;
    }
  }
}

function act(merged, entry) {
  const found = find(merged, entry.target);
  if (!found) {
    return;
  }
  const { thread } = found;
  switch (entry.kind) {
    case 'resolve': {
      thread.status = 'resolved';
      break;
    }
    case 'reopen': {
      thread.status = thread.status === 'resolved' ? reopened(thread) : thread.status;
      break;
    }
    case 'public': {
      reveal(found);
      break;
    }
    case 'delete': {
      applyDeletion(merged, found, deletionOf(thread, found.comment.id, 'owner'));
      break;
    }
    case 'photo': {
      givePhoto(found.comment, entry.photo);
      break;
    }
    default: {
      break;
    }
  }
}

// The message may have been withdrawn since its photo was taken in.
function givePhoto(comment, photo) {
  if (!comment.withdrawn) {
    comment.photo ??= photo;
  }
}

function add(merged, { deleted: _deleted, ...comment }) {
  if (!comment.parentId) {
    merged.push({ ...comment, replies: [] });
    return;
  }
  const parent = find(merged, comment.parentId);
  if (parent) {
    parent.thread.replies.push({ ...comment, parentId: parent.thread.id });
  }
}

export function find(threads, id) {
  for (const thread of threads) {
    if (thread.id === id) {
      return { comment: thread, thread };
    }
    const reply = thread.replies.find((candidate) => candidate.id === id);
    if (reply) {
      return { comment: reply, thread };
    }
  }
  return null;
}

const isPrivateIn = (comment, thread) => Boolean(comment.private || thread.private);

// Hidden when nothing public is left, so guests never learn a private reply exists.
// A change names no answer the replies don't have: the name alone would tell of a private one. It must match
// withoutUntold in internal/server/guest_api.go (test/rules/guest-answers.json).
const withoutUntold = (changes, replies) =>
  changes.map(({ answer, ...change }) => (replies.some(({ id }) => id === answer) ? { ...change, answer } : change));

function sharedPart(thread) {
  const replies = thread.replies.filter((reply) => !isPrivateIn(reply, thread));
  const isShown = !isPrivateIn(thread, thread) && (!thread.withdrawn || replies.length > 0);
  const changes = thread.changes && withoutUntold(thread.changes, replies);
  return isShown ? { ...thread, replies, ...(changes && { changes }) } : null;
}

// The only fields of a comment a guest receives. Listing them, instead of removing the owner-only
// ones, keeps a field added later hidden. Keep it equal to guestComment in internal/server/guest_api.go
// (test/rules/guest-fields.json).
export const GUEST_FIELDS = [
  'id',
  'pageId',
  'parentId',
  'author',
  'body',
  'anchor',
  'status',
  'guestName',
  'withdrawn',
  'createdAt',
  'resolvedAt',
  'photo',
  'changes',
];

const guestComment = (comment, viewer) => ({
  ...Object.fromEntries(
    GUEST_FIELDS.filter((field) => Object.hasOwn(comment, field)).map((field) => [field, comment[field]]),
  ),
  status: comment.status === 'resolved' ? 'resolved' : 'posted',
  mine: viewer !== '' && comment.guestId === viewer,
});

const forGuest = (thread, viewer) => ({
  ...guestComment(thread, viewer),
  replies: thread.replies.map((reply) => guestComment(reply, viewer)),
});

export const forViewer = (threads, viewer, isOwner, version) =>
  isOwner
    ? threads.map((thread) => asMine(changesOn(thread, version), viewer))
    : threads
        .map((thread) => sharedPart(thread))
        .filter(Boolean)
        .map((thread) => forGuest(changesOn(thread, version), viewer));

// A comment through a link is made on the copy the link shows. A place of another state came from a tab that still showed
// an older copy, so the comment is refused, as on the wifi link. A copy an older fusen published names no state to tell
// by. A reply is where its thread is.
export function mayPlace(place, source, parent) {
  if (place && parent) {
    throw new HttpError(400, 'a reply has no place of its own');
  }
  if (place && source && place.source !== source) {
    throw new HttpError(409, 'the page was updated; click the part again to comment on it');
  }
}

// What a link is told of the copy it shows. Its source and check are what a tab needs to tell whether its reading is the
// file's; a copy from an earlier release says less.
export const versionSeen = ({ version, published_at: createdAt, source, file_check: fileCheck }) => ({
  number: version,
  createdAt,
  ...(source && { source }),
  ...(fileCheck && { fileCheck }),
});

// What someone on the link sees of the copy: threads, and the places of those threads. A comment fusen has not taken
// yet has its place in the inbox. A place may be of a copy before this one, whose thing the tab then looks for.
export function viewOf({ threads, places, inbox }, { viewer, isOwner, version }) {
  const seen = forViewer(threads, viewer, isOwner, version);
  const waiting = inbox.filter((entry) => entry.place).map((entry) => [entry.id, entry.place]);
  const all = { ...Object.fromEntries(waiting), ...places };
  const told = seen.filter(({ id }) => all[id]);
  return { threads: seen, places: Object.fromEntries(told.map(({ id }) => [id, all[id]])) };
}

export const messagesIn = (threads) => threads.flatMap((thread) => [thread, ...(thread.replies ?? [])]);

// The blobs that these messages and places name, by kind.
export const namedBlobs = (messages, places) => ({
  readings: places.flatMap((place) => place.reading ?? []),
  photos: messages.flatMap((message) =>
    [message.photo, ...(message.changes ?? []).map((change) => change.photo)].flatMap((photo) => photo?.id ?? []),
  ),
});

export function visible(threads, id, isOwner) {
  const found = find(threads, id);
  if (!found || isOwner) {
    return found;
  }
  const shared = sharedPart(found.thread);
  return shared && find([shared], id);
}

export function askOf(input, isOwner) {
  const isAsked = input.ask === true;
  const isPrivate = input.private === true;
  if (!isOwner && (isAsked || isPrivate)) {
    throw new HttpError(403, 'only the owner asks the agent');
  }
  if (isPrivate && !isAsked) {
    throw new HttpError(400, 'only questions for the agent can be private');
  }
  return { isAsked, isPrivate };
}

export function parentOf(threads, parentId, isOwner) {
  if (!parentId) {
    return null;
  }
  const parent = visible(threads, parentId, isOwner);
  if (!parent) {
    throw new HttpError(404, 'no such comment');
  }
  return parent;
}

export function countGuest(threads, guestId) {
  const all = messagesIn(threads).filter((comment) => comment.author === 'guest');
  return { all: all.length, own: all.filter((comment) => comment.guestId === guestId).length };
}

export function mayAdd({ threads, places }, guestId, { commentsPerPage, commentsPerGuest }) {
  const { all, own } = countGuest(threads, guestId);
  if (all >= commentsPerPage || bytesOf({ threads, places }).length >= limits.pageKilobytes * 1024) {
    throw new HttpError(429, 'this page has too many comments to take more');
  }
  if (own >= commentsPerGuest) {
    throw new HttpError(429, 'you have too many comments on this page to add more');
  }
}

export function mayJoin(open, guest, { tabsPerPage, tabsPerGuest }) {
  if (open.length >= tabsPerPage) {
    throw new HttpError(429, 'This page is busy; refresh to see new comments');
  }
  if (guest !== null && open.filter((other) => other === guest).length >= tabsPerGuest) {
    throw new HttpError(429, 'Too many tabs open on this page. Close one and try again.');
  }
}

export function guestDeletion(threads, id, viewer) {
  if (!visible(threads, id, false)) {
    throw new HttpError(404, 'no such comment');
  }
  const { comment, thread } = find(threads, id);
  if (comment.guestId !== viewer) {
    throw new HttpError(403, 'not your comment');
  }
  const plan = deletionOf(asMine(thread, viewer), id, 'guest');
  if (!plan) {
    throw new HttpError(409, 'this comment was deleted already');
  }
  return { comment, thread, plan };
}

// The message a guest may give a photo: the first of a thread they opened through the link, once.
export function photoTarget(threads, id, viewer) {
  const found = find(threads, id);
  if (!found || found.comment !== found.thread || found.comment.guestId !== viewer) {
    throw new HttpError(404, 'no such comment');
  }
  if (found.comment.withdrawn) {
    throw new HttpError(400, 'this message takes no photo');
  }
  if (found.comment.photo) {
    throw new HttpError(409, 'this message has a photo already', { code: 'taken' });
  }
  return found.comment;
}

const base64url = (bytes) =>
  btoa(String.fromCodePoint(...new Uint8Array(bytes)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');

async function sign(secret, value) {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(`fusen guest cookie\0${secret}`),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(value));
  return base64url(signature.slice(0, 16));
}

// The id of a blob is made of what it holds.
export async function blobId(bytes) {
  return hex(await crypto.subtle.digest('SHA-256', bytes));
}

export const hashOf = (text) => blobId(encoder.encode(text));

export async function isSameText(a, b) {
  const [left, right] = await Promise.all(
    [a, b].map(async (text) => new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text)))),
  );
  let difference = 0;
  for (const [index, byte] of left.entries()) {
    difference |= byte ^ right[index];
  }
  return difference === 0;
}

export async function newCookie(secret) {
  const value = base64url(crypto.getRandomValues(new Uint8Array(32)));
  return `${value}.${await sign(secret, value)}`;
}

export async function guestIdOf(secret, cookie) {
  const parts = /^([\w-]{20,})\.([\w-]+)$/.exec(cookie);
  if (!parts || !(await isSameText(parts[2], await sign(secret, parts[1])))) {
    return '';
  }
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(parts[1]));
  return hex(digest).slice(0, 16);
}

const WINDOW_MS = 60_000;

// A null guest is the owner, whom the per-guest limits leave alone.
export function writeBuckets(pageId, guestId, { commentsPerMinute, commentsPerGuestPerMinute }) {
  const page = { key: `page/${pageId}`, perMinute: commentsPerMinute };
  return guestId === null
    ? [page]
    : [page, { key: `guest/${pageId}/${guestId}`, perMinute: commentsPerGuestPerMinute }];
}

// Mirrors internal/server/limiter.go.
export class RateLimiter {
  #windows = new Map();

  #windowOf(key, now) {
    const window = this.#windows.get(key) ?? { start: now, count: 0 };
    this.#windows.set(key, window);
    return window;
  }

  #forgetOld(now) {
    for (const [key, window] of this.#windows) {
      if (now - window.start >= WINDOW_MS) {
        this.#windows.delete(key);
      }
    }
  }

  get size() {
    return this.#windows.size;
  }

  allow(now, ...buckets) {
    this.#forgetOld(now);
    const windows = buckets.map(({ key }) => this.#windowOf(key, now));
    if (buckets.some(({ perMinute }, at) => windows[at].count >= perMinute)) {
      return false;
    }
    for (const window of windows) {
      window.count += 1;
    }
    return true;
  }
}

export const refusedCode = (status) => 4000 + status;

export const stampOf = (version, revision) => `${version}.${revision}`;

export function changeSince(last, version, stamp) {
  if (last === stamp) {
    return '';
  }
  return !last || last.startsWith(`${version}.`) ? 'threads' : 'reload';
}

export function firstMessage(last, page, version) {
  const stamp = stampOf(page.version, page.revision);
  return { event: changeSince(last, page.version, stamp), stamp, version };
}

export const shouldHearVersion = (seat, version) => seat !== null && seat.version !== version;

export const OWNER_KEY = 'owner';
const PLACES = new Set(['laptop', 'phone', 'wifi', 'cloudflare']);

export async function personKey(viewer) {
  const digest = await hashOf(`fusen person\0${viewer}`);
  return digest.slice(0, 12);
}

export function cleanPeople(list) {
  if (!Array.isArray(list)) {
    throw new HttpError(400, 'people is a list');
  }
  return list.slice(0, PAGE_LIMITS.tabsPerPage).map((person) => {
    if (typeof person?.key !== 'string' || !PLACES.has(person.where)) {
      throw new HttpError(400, 'bad person');
    }
    const isOwner = person.key === OWNER_KEY;
    return {
      key: person.key.slice(0, 64),
      ...(!isOwner && { name: cleanName(person.name) }),
      role: isOwner ? 'owner' : 'guest',
      where: person.where,
    };
  });
}

const AGENT_STATES = new Set(['listening', 'working', 'offline']);
const AGENT_LABEL_LENGTH = 40;

export function cleanAgent(agent) {
  if (!AGENT_STATES.has(agent?.state) || (agent.label !== undefined && typeof agent.label !== 'string')) {
    throw new HttpError(400, 'bad agent');
  }
  return { state: agent.state, ...(agent.label && { label: agent.label.slice(0, AGENT_LABEL_LENGTH) }) };
}

export const agentOnPhone = (isLaptopOn, agent) => (isLaptopOn && agent) || { state: 'offline' };

export function seenBy(key, ...lists) {
  const met = new Set([key]);
  return lists.flat().filter((person) => {
    const isNew = !met.has(person.key);
    met.add(person.key);
    return isNew;
  });
}
