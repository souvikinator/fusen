import { DurableObject } from 'cloudflare:workers';
import NOTICE from '../notice.html';
import {
  cookieHeader,
  cookieOf,
  expiryOf,
  filePart,
  isSocket,
  json,
  keepPrivate,
  pageMeta,
  phonePage,
  readForm,
  refusal,
  refuseForeign,
  routeOf,
  TOKEN,
} from './http.js';
import {
  agentOnPhone,
  asGuest,
  askOf,
  BLOB_BYTES,
  blobId,
  cleanAgent,
  cleanAnchor,
  cleanBody,
  cleanName,
  cleanPeople,
  find,
  firstMessage,
  guestDeletion,
  guestIdOf,
  hashOf,
  HttpError,
  imageType,
  isOfCopy,
  isSameText,
  LIMITS,
  mayAdd,
  mayJoin,
  merge,
  messagesIn,
  namedBlobs,
  shouldHearVersion,
  newCookie,
  newId,
  OWNER_KEY,
  PAGE_LIMITS,
  pageLimits,
  parentOf,
  personKey,
  photoSent,
  photoTarget,
  placeSent,
  RateLimiter,
  readBytes,
  readJson,
  refusedCode,
  seenBy,
  stampOf,
  viewOf,
  WITHDRAWN,
  writeBuckets,
} from './rules.js';
import { migrate } from './schema.js';

const PART_BYTES = 1 << 20;
const OWNER = 'owner';
const guestsOf = (pageId) => `page:${pageId}`;
const GONE = refusedCode(404);
const ON_COMMENT = new Set(['public', 'delete']);

export default {
  fetch(request, env) {
    return env.PAGES.get(env.PAGES.idFromName('fusen')).fetch(request);
  },
};

export class Pages extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.secret = env.OWNER_SECRET ?? '';
    this.version = env.FUSEN_VERSION ?? '';
    this.storage = ctx.storage;
    this.sql = ctx.storage.sql;
    this.limiter = new RateLimiter();
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    ctx.storage.transactionSync(() => migrate(this.sql));
    this.announceVersion();
  }

  announceVersion() {
    for (const socket of this.ctx.getWebSockets()) {
      const seat = socket.deserializeAttachment();
      if (socket.readyState !== WebSocket.OPEN || !shouldHearVersion(seat, this.version)) {
        continue;
      }
      socket.serializeAttachment({ ...seat, version: this.version });
      socket.send(JSON.stringify({ version: this.version }));
    }
  }

  async fetch(request) {
    if (this.secret === '') {
      return json(503, { error: 'this Worker has no secret yet: run `fusen connect cloudflare` again' });
    }
    const url = new URL(request.url);
    try {
      if (url.pathname.startsWith('/_owner/')) {
        return await this.owner(request, url);
      }
      const link = /^\/s\/([^/]+)(\/.*)?$/.exec(url.pathname);
      return link && TOKEN.test(link[1])
        ? keepPrivate(await this.visit(request, url, link[1], link[2] ?? ''))
        : json(404, { error: 'not found' });
    } catch (error) {
      if (error instanceof HttpError) {
        return json(error.status, { error: error.message });
      }
      console.error(error);
      return json(500, { error: 'something went wrong' });
    }
  }

  async visit(request, url, token, path) {
    try {
      refuseForeign(request, url, path);
      return await this.guest(request, url, token, path);
    } catch (error) {
      if (!(error instanceof HttpError)) {
        throw error;
      }
      return isSocket(request) ? refusedSocket(error) : refusal(error, path, NOTICE);
    }
  }

  rows(query, ...bindings) {
    return [...this.sql.exec(query, ...bindings)];
  }

  number(name) {
    const [row] = this.rows('SELECT value FROM numbers WHERE name = ?', name);
    return row ? row.value : 0;
  }

  async owner(request, url) {
    const given = (request.headers.get('authorization') ?? '').replace(/^Bearer /, '');
    if (!(await isSameText(given, this.secret))) {
      return json(401, { error: "this isn't the secret fusen was set up with" });
    }
    const { name, id } = routeOf(
      request,
      url.pathname,
      /^\/_owner\/pages\/(p_[\da-f]+)(\/phone)?$/,
      '/_owner/pages/:id',
    );
    switch (name) {
      case 'GET /_owner/info': {
        return json(200, { version: this.version });
      }
      case 'GET /_owner/socket': {
        for (const socket of this.openSockets(OWNER)) {
          socket.close(refusedCode(409), 'fusen connected again');
        }
        return this.accept(request, OWNER).response;
      }
      case 'PUT /_owner/pages/:id': {
        return this.putPage(id, await readForm(request));
      }
      case 'PATCH /_owner/pages/:id': {
        return this.setExpiry(id, await readJson(request, LIMITS.ownerRequestBytes));
      }
      case 'DELETE /_owner/pages/:id': {
        this.storage.transactionSync(() => this.deleteRows(id));
        this.closeLink(id);
        return json(200, { deleted: id });
      }
      case 'PUT /_owner/pages/:id/phone': {
        return this.setPhone(id, await readJson(request, LIMITS.ownerRequestBytes));
      }
      case 'DELETE /_owner/pages/:id/phone': {
        this.storage.transactionSync(() => {
          this.sql.exec('DELETE FROM phones WHERE page_id = ?', id);
          this.sql.exec('DELETE FROM replaced_phones WHERE page_id = ?', id);
        });
        return json(200, { deleted: id });
      }
      case 'POST /_owner/sync': {
        return json(200, this.sync(await readJson(request, LIMITS.ownerRequestBytes)));
      }
      default: {
        return this.ownerBlobs(request, url.pathname);
      }
    }
  }

  async ownerBlobs(request, path) {
    const route = /^\/_owner\/pages\/(p_[\da-f]+)\/blobs(?:\/(readings|photos)\/([\da-f]{64}))?$/.exec(path);
    if (!route) {
      return json(404, { error: 'not found' });
    }
    const [, pageId, kind, id] = route;
    switch (`${request.method} ${kind ? 'one' : 'all'}`) {
      case 'GET all': {
        return json(200, this.blobIds(pageId));
      }
      case 'GET one': {
        const data = this.blob(pageId, kind, id);
        return data ? new Response(data) : json(404, { error: 'no such file' });
      }
      case 'PUT one': {
        const data = await readBytes(request, BLOB_BYTES[kind]);
        if ((await blobId(data)) !== id) {
          throw new HttpError(400, 'these are not the bytes of this id');
        }
        this.keepBlob(pageId, kind, id, data);
        return json(200, { kept: id });
      }
      default: {
        return json(404, { error: 'not found' });
      }
    }
  }

  keepBlob(pageId, kind, id, data) {
    this.sql.exec('INSERT OR IGNORE INTO blobs (page_id, kind, id, data) VALUES (?, ?, ?, ?)', pageId, kind, id, data);
  }

  blob(pageId, kind, id) {
    const [row] = this.rows('SELECT data FROM blobs WHERE page_id = ? AND kind = ? AND id = ?', pageId, kind, id);
    return row?.data;
  }

  blobIds(pageId) {
    const ids = { readings: [], photos: [] };
    for (const { kind, id } of this.rows('SELECT kind, id FROM blobs WHERE page_id = ?', pageId)) {
      ids[kind].push(id);
    }
    return ids;
  }

  // A page's lists are taken only when every blob they name is here, so nobody is told of one they can't get.
  hasBlobs(pageId, threads, places) {
    const kept = this.blobIds(pageId);
    const named = namedBlobs(messagesIn(threads), Object.values(places));
    return Object.entries(named).every(([kind, ids]) => ids.every((id) => kept[kind].includes(id)));
  }

  // Call inside a transaction, once the page's threads are stored.
  keepPlaces(pageId, places) {
    this.sql.exec('DELETE FROM places WHERE page_id = ?', pageId);
    for (const [commentId, place] of Object.entries(places)) {
      this.sql.exec(
        'INSERT INTO places (page_id, comment_id, place) VALUES (?, ?, ?)',
        pageId,
        commentId,
        JSON.stringify(place),
      );
    }
  }

  placesKept(pageId) {
    const rows = this.rows('SELECT comment_id, place FROM places WHERE page_id = ?', pageId);
    return Object.fromEntries(rows.map((row) => [row.comment_id, JSON.parse(row.place)]));
  }

  dropUnnamedBlobs(pageId) {
    const [page] = this.rows('SELECT threads FROM pages WHERE id = ?', pageId);
    const entries = this.inbox(pageId);
    const named = namedBlobs(
      [...messagesIn(page ? JSON.parse(page.threads) : []), ...entries],
      [...Object.values(this.placesKept(pageId)), ...entries.flatMap((entry) => entry.place ?? [])],
    );
    const kept = Object.entries(this.blobIds(pageId));
    const unnamed = kept.flatMap(([kind, ids]) =>
      ids.filter((id) => !named[kind].includes(id)).map((id) => [kind, id]),
    );
    for (const [kind, id] of unnamed) {
      this.sql.exec('DELETE FROM blobs WHERE page_id = ? AND kind = ? AND id = ?', pageId, kind, id);
    }
  }

  // Call inside a transaction. False when a blob they name is missing: then nothing of them is taken.
  takeLists(pageId, threads, places) {
    if (!this.hasBlobs(pageId, threads, places)) {
      return false;
    }
    const updated = this.sql.exec(
      'UPDATE pages SET threads = ?, revision = revision + 1 WHERE id = ?',
      JSON.stringify(threads),
      pageId,
    );
    if (updated.rowsWritten > 0) {
      this.keepPlaces(pageId, places);
    }
    this.dropUnnamedBlobs(pageId);
    return true;
  }

  async putPage(pageId, form) {
    const meta = pageMeta(form.get('meta'));
    const expiresAt = expiryOf(meta.expiresAt);
    const shell = await filePart(form, 'shell');
    const content = await filePart(form, 'content');
    this.storage.transactionSync(() => {
      const [owner] = this.rows('SELECT id FROM pages WHERE token = ?', meta.token);
      if (owner && owner.id !== pageId) {
        throw new HttpError(409, 'another page has this link');
      }
      if (!this.hasBlobs(pageId, meta.threads, meta.places)) {
        throw new HttpError(409, 'the page names a file the Worker does not have');
      }
      this.sql.exec(
        `INSERT INTO pages
           (id, token, title, version, published_at, expires_at, shell_policy, content_policy, threads, source)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET token = excluded.token, title = excluded.title, version = excluded.version,
           published_at = excluded.published_at, expires_at = excluded.expires_at, shell_policy = excluded.shell_policy,
           content_policy = excluded.content_policy, threads = excluded.threads, source = excluded.source,
           revision = revision + 1`,
        pageId,
        meta.token,
        meta.title,
        meta.version,
        meta.publishedAt,
        expiresAt,
        meta.shellPolicy,
        meta.contentPolicy,
        JSON.stringify(meta.threads),
        meta.source,
      );
      this.keepPlaces(pageId, meta.places);
      this.dropUnnamedBlobs(pageId);
      this.sql.exec('DELETE FROM files WHERE page_id = ?', pageId);
      this.putFile(pageId, 'shell', shell);
      this.putFile(pageId, 'content', content);
    });
    this.tellGuests(pageId, 'reload');
    return json(200, { published: pageId });
  }

  putFile(pageId, name, data) {
    const parts = Math.max(1, Math.ceil(data.length / PART_BYTES));
    for (let part = 0; part < parts; part += 1) {
      const slice = data.slice(part * PART_BYTES, (part + 1) * PART_BYTES);
      this.sql.exec('INSERT INTO files (page_id, name, part, data) VALUES (?, ?, ?, ?)', pageId, name, part, slice);
    }
  }

  setExpiry(pageId, { expiresAt }) {
    const at = expiryOf(expiresAt);
    const updated = this.sql.exec('UPDATE pages SET expires_at = ? WHERE id = ?', at, pageId);
    if (updated.rowsWritten === 0) {
      return json(404, { error: 'no such page' });
    }
    if (at !== null && at <= Date.now()) {
      this.closeLink(pageId);
    }
    return json(200, { expiresAt });
  }

  setPhone(pageId, { codeHash }) {
    if (!/^[\da-f]{64}$/.test(codeHash ?? '')) {
      return json(400, { error: 'bad code' });
    }
    if (this.rows('SELECT id FROM pages WHERE id = ?', pageId).length === 0) {
      return json(404, { error: 'no such page' });
    }
    const [before] = this.rows('SELECT device FROM phones WHERE page_id = ?', pageId);
    const replaced = before?.device ?? null;
    this.storage.transactionSync(() => {
      if (replaced !== null) {
        this.sql.exec('INSERT OR IGNORE INTO replaced_phones (page_id, device) VALUES (?, ?)', pageId, replaced);
      }
      this.sql.exec('INSERT OR REPLACE INTO phones (page_id, code_hash, device) VALUES (?, ?, NULL)', pageId, codeHash);
    });
    if (replaced !== null) {
      // The old phone loads the page again, as a guest that is told its link was replaced.
      this.tellPhone(pageId, 'reload');
    }
    return json(200, { phone: pageId });
  }

  deleteRows(pageId) {
    this.sql.exec('DELETE FROM pages WHERE id = ?', pageId);
    this.sql.exec('DELETE FROM files WHERE page_id = ?', pageId);
    this.sql.exec('DELETE FROM inbox WHERE page_id = ?', pageId);
    this.sql.exec('DELETE FROM phones WHERE page_id = ?', pageId);
    this.sql.exec('DELETE FROM replaced_phones WHERE page_id = ?', pageId);
    this.sql.exec('DELETE FROM people WHERE page_id = ?', pageId);
    this.sql.exec('DELETE FROM agents WHERE page_id = ?', pageId);
    this.sql.exec('DELETE FROM blobs WHERE page_id = ?', pageId);
    this.sql.exec('DELETE FROM places WHERE page_id = ?', pageId);
  }

  sync({ instance, ack, threads, places, people, agents, limits }) {
    const self = this.number('instance');
    const acknowledged = instance === self ? Number(ack) || 0 : 0;
    const changed = Object.entries(threads ?? {});
    const moved = Object.entries(people ?? {}).map(([pageId, list]) => [pageId, cleanPeople(list)]);
    const turned = Object.entries(agents ?? {}).map(([pageId, agent]) => [pageId, cleanAgent(agent)]);
    let expired = [];
    const taken = [];
    const missing = [];
    this.storage.transactionSync(() => {
      this.sql.exec('DELETE FROM inbox WHERE rev <= ?', acknowledged);
      this.saveLimits(limits);
      for (const [pageId, list] of changed) {
        (this.takeLists(pageId, list, places[pageId]) ? taken : missing).push(pageId);
      }
      for (const [pageId, list] of moved) {
        this.sql.exec('INSERT OR REPLACE INTO people (page_id, list) VALUES (?, ?)', pageId, JSON.stringify(list));
      }
      for (const [pageId, agent] of turned) {
        this.sql.exec('INSERT OR REPLACE INTO agents (page_id, agent) VALUES (?, ?)', pageId, JSON.stringify(agent));
      }
      expired = this.purgeExpired();
    });
    for (const pageId of taken) {
      this.tellGuests(pageId, 'threads');
    }
    for (const [pageId] of moved) {
      this.tellGuests(pageId, 'people');
    }
    for (const [pageId] of turned) {
      this.tellPhone(pageId, 'agent');
    }
    for (const { id } of expired) {
      this.closeLink(id);
    }
    const waiting = this.rows('SELECT entry FROM inbox ORDER BY first_rev');
    this.sql.exec(`INSERT OR REPLACE INTO numbers (name, value) VALUES ('handed', ?)`, this.number('rev'));
    const pages = this.rows('SELECT id FROM pages').map((row) => row.id);
    return {
      instance: self,
      entries: waiting.map((row) => JSON.parse(row.entry)),
      rev: this.number('rev'),
      missing,
      pages,
      people: Object.fromEntries(pages.map((id) => [id, this.peopleHere(id)]).filter(([, list]) => list.length > 0)),
    };
  }

  peopleHere(pageId) {
    return seenBy(
      '',
      this.openSockets(guestsOf(pageId)).map((socket) => socket.deserializeAttachment().person),
    );
  }

  peopleOnLaptop(pageId) {
    const [row] = this.rows('SELECT list FROM people WHERE page_id = ?', pageId);
    return row ? JSON.parse(row.list) : [];
  }

  agentOnLaptop(pageId) {
    const [row] = this.rows('SELECT agent FROM agents WHERE page_id = ?', pageId);
    return row && JSON.parse(row.agent);
  }

  peopleMoved(pageId, mover) {
    this.tellGuests(pageId, 'people', mover);
    this.tell(OWNER, { event: 'people' });
  }

  laptopLeft() {
    const pages = this.rows('SELECT page_id FROM people').map((row) => row.page_id);
    const phones = this.rows('SELECT page_id FROM agents').map((row) => row.page_id);
    this.sql.exec('DELETE FROM people');
    this.sql.exec('DELETE FROM agents');
    for (const pageId of pages) {
      this.tellGuests(pageId, 'people');
    }
    for (const pageId of phones) {
      this.tellPhone(pageId, 'agent');
    }
  }

  saveLimits(sent) {
    const given = Object.entries(pageLimits(sent));
    for (const [name, value] of given) {
      this.sql.exec('INSERT OR REPLACE INTO numbers (name, value) VALUES (?, ?)', name, value);
    }
  }

  purgeExpired() {
    const expired = this.rows(
      'SELECT id FROM pages WHERE expires_at < ? AND id NOT IN (SELECT page_id FROM inbox)',
      Date.now(),
    );
    for (const { id } of expired) {
      this.deleteRows(id);
    }
    return expired;
  }

  limits() {
    return Object.fromEntries(
      Object.entries(PAGE_LIMITS).map(([name, fallback]) => [name, this.number(name) || fallback]),
    );
  }

  accept(request, tag, { first, seat = null } = {}) {
    if (!isSocket(request)) {
      return { response: json(426, { error: 'this is a WebSocket' }) };
    }
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server, [tag]);
    server.serializeAttachment(seat);
    if (first) {
      server.send(JSON.stringify(first));
    }
    return { response: new Response(null, { status: 101, webSocket: client }), socket: server };
  }

  tellGuests(pageId, event, except) {
    const news = this.newsOn(pageId, event);
    if (news) {
      this.tell(guestsOf(pageId), news, except);
    }
  }

  tellPhone(pageId, event) {
    const news = this.newsOn(pageId, event);
    if (!news) {
      return;
    }
    const phones = this.openSockets(guestsOf(pageId)).filter(
      (socket) => socket.deserializeAttachment().person.role === 'owner',
    );
    for (const socket of phones) {
      socket.send(JSON.stringify(news));
    }
  }

  newsOn(pageId, event) {
    const [page] = this.rows('SELECT version, revision FROM pages WHERE id = ?', pageId);
    return page && { event, stamp: stampOf(page.version, page.revision) };
  }

  openSockets(tag) {
    return this.ctx.getWebSockets(tag).filter((socket) => socket.readyState === WebSocket.OPEN);
  }

  tell(tag, message, except) {
    const text = JSON.stringify(message);
    for (const socket of this.openSockets(tag)) {
      if (socket !== except) {
        socket.send(text);
      }
    }
  }

  closeLink(pageId) {
    const tabs = this.openSockets(guestsOf(pageId));
    for (const socket of tabs) {
      socket.close(GONE, 'this link stopped working');
    }
  }

  webSocketMessage(socket) {
    socket.close(1008, 'this socket only listens');
  }

  webSocketClose(socket) {
    if (socket.readyState !== WebSocket.CLOSED) {
      socket.close(1000, 'bye');
    }
    this.left(socket);
  }

  webSocketError(socket) {
    this.left(socket);
  }

  left(socket) {
    const seat = socket.deserializeAttachment();
    if (seat) {
      this.peopleMoved(seat.pageId, socket);
    } else if (this.openSockets(OWNER).length === 0) {
      this.laptopLeft();
    }
  }

  async guest(request, url, token, path) {
    if (path === '') {
      return Response.redirect(`${url.origin}/s/${token}/`, 302);
    }
    const page = this.pageAt(token);
    const viewer = await guestIdOf(this.secret, cookieOf(request));
    const blob = /^\/api\/(readings|photos)\/([\da-f]{64})$/.exec(path);
    if (blob && ['GET', 'HEAD'].includes(request.method)) {
      return this.guestBlob(page, viewer, ...blob.slice(1));
    }
    const { name, id } = routeOf(
      request,
      path,
      /^\/api\/comments\/(c_[\da-f]{8})(\/resolve|\/reopen|\/public|\/photo)?$/,
      '/api/comments/:id',
    );
    switch (name) {
      case 'GET /': {
        return url.searchParams.has('phone') ? phonePage() : this.shell(page, viewer);
      }
      case 'GET /content': {
        return this.file(page, 'content', page.content_policy);
      }
      case 'GET /api': {
        return json(200, this.view(page, viewer, await this.keyOf(page, viewer)));
      }
      case 'GET /api/socket': {
        return this.join(request, page, viewer, url.searchParams);
      }
      case 'POST /api/phone': {
        return this.claimPhone(page, viewer, await readJson(request));
      }
      default: {
        return this.guestWrite(request, this.writer(page, viewer), name, id);
      }
    }
  }

  async join(request, page, viewer, query) {
    const guests = guestsOf(page.id);
    const isOwner = this.isOwner(page, viewer);
    const guest = isOwner ? null : viewer;
    const open = this.openSockets(guests).map((socket) => socket.deserializeAttachment().guest);
    mayJoin(open, guest, this.limits());
    const person = isOwner
      ? { key: OWNER_KEY, role: 'owner', where: 'phone' }
      : {
          key: await personKey(viewer || newId('v')),
          name: cleanName(query.get('name')),
          role: 'guest',
          where: 'cloudflare',
        };
    const { response, socket } = this.accept(request, guests, {
      first: firstMessage(query.get('since'), page, this.version),
      seat: { pageId: page.id, person, guest, version: this.version },
    });
    if (socket) {
      this.peopleMoved(page.id, socket);
    }
    return response;
  }

  async keyOf(page, viewer) {
    const key = await personKey(viewer);
    return this.isOwner(page, viewer) ? OWNER_KEY : key;
  }

  async guestWrite(request, writer, name, id) {
    switch (name) {
      case 'POST /api/comments': {
        return json(200, { comment: await this.post(writer, await readJson(request)) });
      }
      case 'PUT /api/comments/:id/photo': {
        await this.putPhoto(writer, id, await readJson(request));
        return json(200, { kept: true });
      }
      case 'DELETE /api/comments/:id': {
        this.deleteComment(writer, id);
        return json(200, { deleted: true });
      }
      case 'POST /api/comments/:id/resolve': {
        return json(200, { resolved: this.act(ownerOnly(writer), 'resolve', id) });
      }
      case 'POST /api/comments/:id/reopen': {
        return json(200, { reopened: this.act(ownerOnly(writer), 'reopen', id) });
      }
      case 'POST /api/comments/:id/public': {
        return json(200, { revealed: this.act(ownerOnly(writer), 'public', id) });
      }
      default: {
        throw new HttpError(404, 'not found');
      }
    }
  }

  pageAt(token) {
    const [page] = this.rows('SELECT * FROM pages WHERE token = ?', token);
    if (!page) {
      throw new HttpError(404, "This link doesn't work. Ask whoever shared it for a new one.");
    }
    if (page.expires_at !== null && page.expires_at <= Date.now()) {
      throw new HttpError(410, 'This link has expired or was turned off. Ask whoever shared it for a new one.');
    }
    return page;
  }

  async shell(page, viewer) {
    const view = JSON.stringify(this.view(page, viewer, await this.keyOf(page, viewer))).replaceAll(
      '<',
      String.raw`\u003c`,
    );
    const response = new HTMLRewriter()
      .on('body', {
        element(body) {
          body.append(`<script type="application/json" id="fusen-view">${view}</script>`, { html: true });
        },
      })
      .transform(this.file(page, 'shell', page.shell_policy));
    if (viewer === '') {
      response.headers.append('set-cookie', cookieHeader(await newCookie(this.secret)));
    }
    return response;
  }

  async claimPhone(page, viewer, { code }) {
    if (typeof code !== 'string') {
      throw new HttpError(400, 'bad code');
    }
    const codeHash = await hashOf(code);
    const cookie = viewer === '' ? await newCookie(this.secret) : null;
    const device = cookie ? await guestIdOf(this.secret, cookie) : viewer;
    const claimed = this.storage.transactionSync(() => {
      const claim = this.sql.exec(
        'UPDATE phones SET device = ? WHERE page_id = ? AND code_hash = ? AND (device IS NULL OR device = ?)',
        device,
        page.id,
        codeHash,
        device,
      );
      if (claim.rowsWritten > 0) {
        this.sql.exec('DELETE FROM replaced_phones WHERE page_id = ? AND device = ?', page.id, device);
      }
      return claim;
    });
    if (claimed.rowsWritten === 0) {
      const isRightCode =
        this.rows('SELECT 1 FROM phones WHERE page_id = ? AND code_hash = ?', page.id, codeHash).length > 0;
      throw isRightCode
        ? new HttpError(
            409,
            "This phone link was already opened on another device. Make a new one in fusen's Share panel.",
          )
        : new HttpError(403, "This phone link was turned off or replaced. Make a new one in fusen's Share panel.");
    }
    const response = json(200, { claimed: true });
    if (cookie) {
      response.headers.append('set-cookie', cookieHeader(cookie));
    }
    return response;
  }

  isReplacedPhone(page, viewer) {
    return (
      viewer !== '' &&
      this.rows('SELECT 1 FROM replaced_phones WHERE page_id = ? AND device = ?', page.id, viewer).length > 0
    );
  }

  isOwner(page, viewer) {
    return (
      viewer !== '' && this.rows('SELECT 1 FROM phones WHERE page_id = ? AND device = ?', page.id, viewer).length > 0
    );
  }

  // Never kept by the browser: going back to the page, or opening its tab again, would show the version from then.
  file(page, name, policy) {
    const parts = this.rows('SELECT data FROM files WHERE page_id = ? AND name = ? ORDER BY part', page.id, name);
    return new Response(new Blob(parts.map((row) => row.data)), {
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': policy,
        'cache-control': 'no-store',
      },
    });
  }

  inbox(pageId) {
    const rows = this.rows('SELECT entry FROM inbox WHERE page_id = ? ORDER BY first_rev', pageId);
    return rows.map((row) => JSON.parse(row.entry));
  }

  threads(page) {
    return merge(JSON.parse(page.threads), this.inbox(page.id));
  }

  // What this viewer sees of the page: the view and the files it may be given both go by it.
  shownTo(page, viewer) {
    const inbox = this.inbox(page.id);
    const lists = { threads: merge(JSON.parse(page.threads), inbox), places: this.placesKept(page.id), inbox };
    const copy = { version: page.version, source: page.source };
    return viewOf(lists, { viewer, isOwner: this.isOwner(page, viewer), ...copy });
  }

  guestBlob(page, viewer, kind, id) {
    const { threads, places } = this.shownTo(page, viewer);
    const named = namedBlobs(messagesIn(threads), Object.values(places));
    const data = named[kind].includes(id) && this.blob(page.id, kind, id);
    if (!data) {
      throw new HttpError(404, 'not found');
    }
    const type = kind === 'readings' ? 'application/json' : imageType(new Uint8Array(data));
    // It never changes: its id is made of what it holds.
    return new Response(data, {
      headers: { 'content-type': type, 'cache-control': 'private, max-age=31536000, immutable' },
    });
  }

  view(page, viewer, key) {
    const isOwner = this.isOwner(page, viewer);
    const isLaptopOn = this.openSockets(OWNER).length > 0;
    return {
      role: isOwner ? 'owner' : 'guest',
      isPhoneReplaced: !isOwner && this.isReplacedPhone(page, viewer),
      page: { id: page.id, title: page.title },
      ...this.shownTo(page, viewer),
      people: seenBy(key, this.peopleOnLaptop(page.id), this.peopleHere(page.id)),
      agent: isOwner ? agentOnPhone(isLaptopOn, this.agentOnLaptop(page.id)) : { state: 'offline' },
      version: { number: page.version, createdAt: page.published_at },
      stamp: stampOf(page.version, page.revision),
    };
  }

  writer(page, viewer) {
    if (viewer === '') {
      throw new HttpError(403, 'reload the page to comment');
    }
    return { page, viewer, threads: this.threads(page), isOwner: this.isOwner(page, viewer) };
  }

  // Call only once the write is accepted: refused ones cost nothing.
  charge({ page, viewer, isOwner }) {
    const buckets = writeBuckets(page.id, isOwner ? null : viewer, this.limits());
    if (!this.limiter.allow(Date.now(), ...buckets)) {
      throw new HttpError(429, 'too many comments at once; wait a minute');
    }
  }

  async post(writer, input) {
    const sent = placeSent(input);
    return this.add(writer, input, sent && { ...sent, readingId: await blobId(sent.reading) });
  }

  add(writer, input, sent) {
    const { page, viewer, threads, isOwner } = writer;
    mayAdd(threads, isOwner ? null : viewer, this.limits());
    const { isAsked, isPrivate } = askOf(input, isOwner);
    const body = cleanBody(input.body);
    const anchor = cleanAnchor(input.anchor);
    const parent = parentOf(threads, input.parentId, isOwner);
    this.charge(writer);
    const now = new Date().toISOString();
    const comment = {
      id: this.freshId(threads, 'c'),
      pageId: page.id,
      parentId: parent ? parent.thread.id : null,
      author: isOwner ? 'user' : 'guest',
      body,
      anchor: parent ? null : anchor,
      status: isAsked ? 'sent' : 'posted',
      ...(isAsked && { ask: true, sentAt: now }),
      ...((isPrivate || parent?.thread.private) && { private: true }),
      guestName: isOwner ? '' : cleanName(input.name),
      guestId: viewer,
      createdAt: now,
    };
    this.save(this.placed(page, comment, sent));
    return asGuest(comment, viewer);
  }

  // A place from a tab that still shows an older copy is not kept: nobody would be told of it, and fusen drops it.
  placed(page, comment, sent) {
    if (!sent || !isOfCopy(sent, page.source)) {
      return comment;
    }
    this.keepBlob(page.id, 'readings', sent.readingId, sent.reading);
    return { ...comment, place: { source: sent.source, reading: sent.readingId, memory: sent.memory } };
  }

  async putPhoto({ page, viewer }, commentId, input) {
    const { image, facts } = photoSent(input);
    const id = await blobId(image);
    // Read here, after the waiting: another photo may have come meanwhile.
    const threads = this.threads(page);
    const target = photoTarget(threads, commentId, viewer).id;
    this.keepBlob(page.id, 'photos', id, image);
    // An entry of its own, not the comment said again: fusen may have taken the comment, and deleted it, already.
    const entry = { id: this.freshId(threads, 'x'), pageId: page.id, kind: 'photo', target, guestId: viewer };
    this.save({ ...entry, photo: { ...facts, id } });
  }

  freshId(threads, prefix) {
    let id = newId(prefix);
    while (find(threads, id) || this.rows('SELECT id FROM inbox WHERE id = ?', id).length > 0) {
      id = newId(prefix);
    }
    return id;
  }

  act({ page, viewer, threads }, kind, commentId) {
    const found = find(threads, commentId);
    if (!found) {
      throw new HttpError(404, 'no such comment');
    }
    const target = ON_COMMENT.has(kind) ? found.comment.id : found.thread.id;
    this.save({ id: this.freshId(threads, 'x'), pageId: page.id, kind, target, guestId: viewer });
    return target;
  }

  deleteComment(writer, commentId) {
    if (writer.isOwner) {
      this.act(ownerOnly(writer), 'delete', commentId);
    } else {
      this.deleteOwn(writer, commentId);
    }
  }

  deleteOwn(writer, commentId) {
    const { page, viewer, threads } = writer;
    const { thread, plan } = guestDeletion(threads, commentId, viewer);
    this.charge(writer);
    const ids = plan.withdraw ? [plan.withdraw] : plan.remove;
    this.storage.transactionSync(() => {
      const affected = [thread, ...thread.replies].filter((message) => ids.includes(message.id));
      for (const comment of affected) {
        this.drop(comment, plan.withdraw !== null);
      }
      this.sql.exec('UPDATE pages SET revision = revision + 1 WHERE id = ?', page.id);
    });
    this.inboxChanged(page.id);
  }

  drop(comment, isWithdrawing) {
    if (!this.isUnseen(comment.id)) {
      this.put({ ...comment, deleted: true });
    } else if (isWithdrawing) {
      this.put({ ...comment, ...WITHDRAWN });
    } else {
      this.sql.exec('DELETE FROM inbox WHERE id = ?', comment.id);
    }
  }

  isUnseen(commentId) {
    return (
      this.rows('SELECT id FROM inbox WHERE id = ? AND first_rev > ?', commentId, this.number('handed')).length > 0
    );
  }

  save(entry) {
    this.storage.transactionSync(() => {
      this.put(entry);
      this.sql.exec('UPDATE pages SET revision = revision + 1 WHERE id = ?', entry.pageId);
    });
    this.inboxChanged(entry.pageId);
  }

  inboxChanged(pageId) {
    this.tellGuests(pageId, 'threads');
    this.tell(OWNER, { event: 'inbox' });
  }

  put({ replies: _replies, ...entry }) {
    const [{ value: rev }] = this.rows(
      `INSERT INTO numbers (name, value) VALUES ('rev', 1)
       ON CONFLICT(name) DO UPDATE SET value = value + 1 RETURNING value`,
    );
    this.sql.exec(
      `INSERT INTO inbox (id, page_id, first_rev, rev, entry) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET rev = excluded.rev, entry = excluded.entry`,
      entry.id,
      entry.pageId,
      rev,
      rev,
      JSON.stringify(entry),
    );
  }
}

function ownerOnly(writer) {
  if (!writer.isOwner) {
    throw new HttpError(403, 'only the owner can do that');
  }
  return writer;
}

function refusedSocket(error) {
  const [client, server] = Object.values(new WebSocketPair());
  server.accept();
  server.close(refusedCode(error.status), error.message);
  return new Response(null, { status: 101, webSocket: client });
}
