// The stand-in answers the comment layer the way fusen's server does, without leaving the tab. It keeps the comments,
// plays the agent, which has one edit ready for each part of the report, and lets a made-up teammate in.
const PAGE = { id: 'demo', title: 'Checkout latency', status: 'open' };
const NO_OTHER_PAGES = { pages: [], update: null };
const PLACES = [
  { name: 'wifi', expires: true },
  { name: 'cloudflare', expires: true },
  { name: 'gist', expires: false },
].map((place) => ({ ...place, ready: true, state: 'off', warnings: [] }));
const NOT_SHARED = { version: null, changed: null, targets: PLACES };

const NO_EDIT_LEFT =
  'I’m a stand-in with one ready edit for each part of this report, and I have none left here. Your own agent would do this one too.';

// How long things take, so they can be followed.
const TAKES_AN_ASK = 500;
const WORKS_FOR = 1700;
const SHOWS_THE_EDIT_FOR = 900;
const OPENS_THE_LINK = 1200;
const READS_FOR = 2200;

const pause = (ms) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

const now = () => new Date().toISOString();

class Refusal extends Error {
  constructor() {
    super('This works once fusen runs on your computer.');
    this.name = 'Refusal';
    this.status = 409;
  }
}

export class StandIn extends EventTarget {
  #api;
  #threads;
  #visit;
  #editAt;
  #makeEdit;
  #tell;
  #goneWith;
  #people = [];
  #agentState = 'listening';
  #lastAnswer = Promise.resolve();
  #made = 0;

  #routes = {
    'GET ': () => this.#view(),
    'GET sharing': () => NOT_SHARED,
    'POST comments': (_, comment) => ({ comment: this.#post(comment) }),
    'DELETE comments': (id) => this.#remove(id),
    'POST comments resolve': (id) => this.#setStatus(id, 'resolved'),
    'POST comments reopen': (id) => this.#setStatus(id, 'posted'),
    'POST comments public': (id) => this.#makePublic(id),
    // The demo shows no photos, so the one the page takes of a comment's thing is not kept.
    'PUT comments photo': () => ({}),
  };

  constructor({ api, threads, visit, editAt, makeEdit, tell, goneWith }) {
    super();
    this.#api = api;
    this.#threads = structuredClone(threads);
    this.#visit = visit;
    this.#editAt = editAt;
    this.#makeEdit = makeEdit;
    this.#tell = tell;
    this.#goneWith = goneWith;
  }

  #view() {
    return structuredClone({
      role: 'owner',
      page: PAGE,
      threads: this.#threads,
      places: {},
      people: this.#people,
      agent: { state: this.#agentState, label: 'stand-in' },
    });
  }

  #newComment(fields) {
    this.#made += 1;
    return { id: `yours-${this.#made}`, status: 'posted', createdAt: now(), replies: [], ...fields };
  }

  #threadOf(id) {
    return this.#threads.find((thread) => thread.id === id || thread.replies.some((reply) => reply.id === id));
  }

  #post({ body, anchor, parentId, ask = false, private: isPrivate = false }) {
    const comment = this.#newComment({ author: 'user', body, anchor, private: isPrivate });
    const thread = parentId ? this.#threadOf(parentId) : comment;
    const place = parentId ? thread.replies : this.#threads;
    place.push(comment);
    if (ask) {
      Object.assign(comment, { status: 'sent', sentAt: comment.createdAt });
      this.dispatchEvent(new Event('asked'));
      this.#lastAnswer = this.#answerNext(this.#lastAnswer, comment, thread);
    }
    return comment;
  }

  // The agent takes one ask at a time, in the order they came.
  async #answerNext(before, ask, thread) {
    await before;
    await pause(TAKES_AN_ASK);
    Object.assign(ask, { status: 'delivered', deliveredAt: now() });
    this.#setAgent('working');
    await pause(WORKS_FOR);
    const isWithdrawn = this.#threadOf(ask.id) === undefined;
    if (!isWithdrawn) {
      await this.#work(ask, thread);
    }
    this.#setAgent('listening');
  }

  async #work(ask, thread) {
    const edit = this.#editAt(thread.anchor);
    if (edit) {
      await this.#makeEdit(edit);
      await pause(SHOWS_THE_EDIT_FOR);
    }
    const answer = { author: 'agent', body: edit?.say ?? NO_EDIT_LEFT, askId: ask.id, private: ask.private };
    thread.replies.push(this.#newComment(answer));
  }

  #setAgent(state) {
    this.#agentState = state;
    this.#tell('comments');
  }

  #setStatus(id, status) {
    this.#threadOf(id).status = status;
  }

  // An answer is made public with its question and the comment its thread starts with.
  #makePublic(id) {
    const thread = this.#threadOf(id);
    const { askId } = thread.replies.find((reply) => reply.id === id);
    for (const comment of [thread, ...thread.replies]) {
      if ([id, askId, thread.id].includes(comment.id)) {
        comment.private = false;
      }
    }
  }

  #remove(id) {
    const thread = this.#threadOf(id);
    const gone = this.#goneWith(thread, id);
    if (gone.includes(thread.id)) {
      this.#threads = this.#threads.filter((other) => other !== thread);
    } else {
      thread.replies = thread.replies.filter((reply) => !gone.includes(reply.id));
    }
  }

  answer(method, url, body) {
    if (url === '/api/overview') {
      return Promise.resolve(NO_OTHER_PAGES);
    }
    const [what = '', id, action] = url.slice(this.#api.length + 1).split('/', 3);
    const route = this.#routes[[`${method} ${what}`, action].filter(Boolean).join(' ')];
    return route ? Promise.resolve(route(id, body)) : Promise.reject(new Refusal());
  }

  // Someone opens the link, looks around and leaves a comment.
  async letVisitorIn() {
    await pause(OPENS_THE_LINK);
    this.#people = [this.#visit.person];
    this.#tell('comments');
    await pause(READS_FOR);
    this.#threads.push({ ...this.#visit.thread, createdAt: now() });
    this.#tell('comments');
  }
}
