import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as settled } from 'node:timers/promises';
import { listen } from '../web/overlay/live.js';

class FakeSocket extends EventTarget {
  static made = [];

  constructor(url) {
    super();
    this.url = url;
    this.sent = [];
    this.closedWith = null;
    this.answers = true;
    FakeSocket.made.push(this);
  }

  send(text) {
    this.sent.push(text);
    if (text === 'ping' && this.answers) {
      this.dispatchEvent(new MessageEvent('message', { data: 'pong' }));
    }
  }

  close(code) {
    this.closedWith = code;
  }

  open() {
    this.dispatchEvent(new Event('open'));
  }

  say(message) {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) }));
  }

  hangUp(code, reason = '') {
    this.dispatchEvent(Object.assign(new Event('close'), { code, reason }));
  }
}

class FakeDocument extends EventTarget {
  hidden = false;
  location = { href: 'https://fusen.example.workers.dev/s/token/' };

  setHidden(hidden) {
    this.hidden = hidden;
    this.dispatchEvent(new Event('visibilitychange'));
  }
}

function start({ hidden = false, since, onVersion, onDown, onUp, dropWhenHidden = false } = {}) {
  FakeSocket.made = [];
  const doc = new FakeDocument();
  doc.hidden = hidden;
  const events = [];
  const reasons = [];
  const onEvent = (event, reason) => {
    events.push(event);
    reasons.push(reason);
  };
  const stop = listen('/s/token/api/socket', onEvent, {
    since,
    onVersion,
    onDown,
    onUp,
    dropWhenHidden,
    doc,
    Socket: FakeSocket,
  });
  return { doc, events, reasons, stop, latest: () => FakeSocket.made.at(-1) };
}

test('a tab connects over wss and hears what changed; with no stamp yet, to load the page', () => {
  const { events, stop, latest } = start();
  assert.equal(latest().url, 'wss://fusen.example.workers.dev/s/token/api/socket');
  latest().open();
  latest().say({ event: 'threads', stamp: '1.0' });
  latest().say({ event: 'threads', stamp: '1.1' });
  latest().say({ event: 'reload', stamp: '2.0' });
  assert.deepEqual(events, ['threads', 'threads', 'reload']);
  stop();
  assert.equal(latest().closedWith, 1000);
});

test('a tab hears the version of the server a connection names, however many times it connects', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  t.mock.method(Math, 'random', () => 0.5);
  const versions = [];
  const { stop, latest } = start({
    onVersion: (version) => {
      versions.push(version);
    },
  });
  latest().open();
  latest().say({ event: '', stamp: '1.0', version: 'v0.1.0' });
  latest().say({ event: 'threads', stamp: '1.1' });
  latest().hangUp(1006);
  t.mock.timers.tick(1000);
  latest().open();
  latest().say({ event: '', stamp: '1.2', version: 'v0.2.0' });
  assert.deepEqual(versions, ['v0.1.0', 'v0.2.0']);
  stop();
});

test('a message with only a version keeps the resume stamp for the next connection', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  t.mock.method(Math, 'random', () => 0.5);
  const versions = [];
  const { stop, latest } = start({
    onVersion: (version) => {
      versions.push(version);
    },
  });
  latest().open();
  latest().say({ event: 'threads', stamp: '1.3' });
  await settled();
  latest().say({ version: 'v0.2.0' });
  await settled();
  assert.deepEqual(versions, ['v0.2.0']);
  latest().hangUp(1006);
  t.mock.timers.tick(1000);
  assert.match(latest().url, /since=1\.3$/);
  stop();
});

test('a page that came with its stamp connects from it', () => {
  const { stop, latest } = start({ since: '3.7' });
  assert.match(latest().url, /since=3\.7$/);
  stop();
});

for (const code of [4404, 4410]) {
  test(`a link that stopped working (${code}) reloads the page and stays closed`, (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    const { events, stop, latest } = start();
    latest().open();
    latest().hangUp(code);
    t.mock.timers.tick(60_000);
    assert.deepEqual(events, ['reload']);
    assert.equal(FakeSocket.made.length, 1);
    stop();
  });
}

test('a refused tab is told why once, and tried again only once the tab is shown again', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const why = 'Too many tabs open on this page. Close one and try again.';
  const { doc, events, reasons, stop, latest } = start();
  latest().open();
  latest().hangUp(4429, why);
  t.mock.timers.tick(10 * 60_000);
  assert.deepEqual(events, ['busy']);
  assert.deepEqual(reasons, [why]);
  assert.equal(FakeSocket.made.length, 1, 'no retries');
  doc.setHidden(true);
  doc.setHidden(false);
  assert.equal(FakeSocket.made.length, 2);
  latest().hangUp(4429, why);
  t.mock.timers.tick(10 * 60_000);
  assert.equal(FakeSocket.made.length, 2, 'still refused, still no retries');
  assert.deepEqual(reasons, [why, why]);
  stop();
});

test('a hidden tab lets go only after a while, and a shown one connects again from its last stamp', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const { doc, stop, latest } = start({ dropWhenHidden: true });
  latest().open();
  latest().say({ event: 'threads', stamp: '1.4' });
  await settled();
  doc.setHidden(true);
  t.mock.timers.tick(60_000);
  assert.deepEqual(latest().sent, ['ping'], 'it keeps the line alive meanwhile');
  assert.equal(latest().closedWith, null);
  t.mock.timers.tick(4 * 60_000);
  assert.equal(latest().closedWith, 1000);

  doc.setHidden(false);
  assert.equal(FakeSocket.made.length, 2);
  assert.match(latest().url, /since=1\.4$/);
  stop();
});

test('a tab opened in the background connects only once shown', () => {
  const { doc, stop } = start({ hidden: true, dropWhenHidden: true });
  assert.equal(FakeSocket.made.length, 0);
  doc.setHidden(false);
  assert.equal(FakeSocket.made.length, 1);
  stop();
});

test('a tab that went hidden while waiting to reconnect stays let go', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const { doc, stop, latest } = start({ dropWhenHidden: true });
  latest().open();
  latest().hangUp(1006);
  doc.setHidden(true);
  t.mock.timers.tick(10 * 60_000);
  assert.equal(FakeSocket.made.length, 1, 'no socket opened behind a hidden tab');
  stop();
});

test('a tab that does not let go of hidden tabs connects, stays and reconnects while hidden', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  t.mock.method(Math, 'random', () => 0.5);
  const { doc, stop, latest } = start({ hidden: true });
  assert.equal(FakeSocket.made.length, 1, 'connected though hidden');
  latest().open();
  doc.setHidden(true);
  t.mock.timers.tick(10 * 60_000);
  assert.equal(latest().closedWith, null, 'a hidden tab keeps its socket');
  latest().hangUp(1006);
  t.mock.timers.tick(1000);
  assert.equal(FakeSocket.made.length, 2, 'and comes back when the server does');
  stop();
});

test('a dropped connection comes back, waiting longer while it keeps failing', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  t.mock.method(Math, 'random', () => 0.5);
  const { stop, latest } = start();
  latest().hangUp(1006);
  t.mock.timers.tick(1000);
  assert.equal(FakeSocket.made.length, 2);
  latest().open();
  latest().hangUp(1006);
  t.mock.timers.tick(1000);
  assert.equal(FakeSocket.made.length, 2, 'the second wait is longer');
  t.mock.timers.tick(1000);
  assert.equal(FakeSocket.made.length, 3);

  latest().open();
  latest().say({ event: '', stamp: '1.0' });
  latest().hangUp(1006);
  t.mock.timers.tick(1000);
  assert.equal(FakeSocket.made.length, 4, 'the wait starts short again');
  stop();
  t.mock.timers.tick(10 * 60_000);
  assert.equal(FakeSocket.made.length, 4, 'nothing runs after stop');
});

test('a tab stops trying after ten failed tries in a row, and tries again once shown', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  t.mock.method(Math, 'random', () => 0.5);
  const { doc, stop, latest } = start();
  latest().open();
  for (let tries = 0; tries < 10; tries += 1) {
    latest().hangUp(1006);
    t.mock.timers.tick(60_000);
  }
  assert.equal(FakeSocket.made.length, 11, 'ten tries after the first connection');
  latest().hangUp(1006);
  t.mock.timers.tick(60 * 60_000);
  assert.equal(FakeSocket.made.length, 11, 'no eleventh try');
  doc.setHidden(true);
  doc.setHidden(false);
  assert.equal(FakeSocket.made.length, 12, 'shown again: it connects at once');
  stop();
});

test('a socket that stops answering pings is replaced', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const { stop, latest } = start();
  const first = latest();
  first.open();
  t.mock.timers.tick(2 * 60_000);
  assert.deepEqual(first.sent, ['ping', 'ping'], 'it answers, so it is kept');
  first.answers = false;
  t.mock.timers.tick(2 * 60_000);
  assert.equal(first.closedWith, 1000, 'no answer: it is let go');
  assert.equal(FakeSocket.made.length, 2);
  stop();
});

test('a change counts as seen only once it was acted on, so one cut short is told again', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  t.mock.method(Math, 'random', () => 0.5);
  FakeSocket.made = [];
  const loading = Promise.withResolvers();
  const stop = listen('/s/token/api/socket', () => loading.promise, { doc: new FakeDocument(), Socket: FakeSocket });
  FakeSocket.made.at(-1).open();
  FakeSocket.made.at(-1).say({ event: 'threads', stamp: '1.4' });
  FakeSocket.made.at(-1).hangUp(1006);
  t.mock.timers.tick(1000);
  assert.doesNotMatch(FakeSocket.made.at(-1).url, /since=/);

  loading.resolve();
  await settled();
  FakeSocket.made.at(-1).hangUp(1006);
  t.mock.timers.tick(2000);
  assert.match(FakeSocket.made.at(-1).url, /since=1\.4$/);
  stop();
});

test('a change that failed to load stays unseen, so the next connection tells it again', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  t.mock.method(Math, 'random', () => 0.5);
  FakeSocket.made = [];
  const stop = listen('/s/token/api/socket', () => Promise.resolve(false), {
    since: '1.0',
    doc: new FakeDocument(),
    Socket: FakeSocket,
  });
  FakeSocket.made.at(-1).open();
  FakeSocket.made.at(-1).say({ event: 'threads', stamp: '1.1' });
  await settled();
  FakeSocket.made.at(-1).hangUp(1006);
  t.mock.timers.tick(1000);
  assert.match(FakeSocket.made.at(-1).url, /since=1\.0$/);
  stop();
});

test('a slow earlier change finishing last does not take the stamp back', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  t.mock.method(Math, 'random', () => 0.5);
  FakeSocket.made = [];
  const loads = [Promise.withResolvers(), Promise.withResolvers()];
  const stop = listen('/s/token/api/socket', () => loads.shift().promise, {
    since: '1.0',
    doc: new FakeDocument(),
    Socket: FakeSocket,
  });
  const [first, second] = [...loads];
  FakeSocket.made.at(-1).open();
  FakeSocket.made.at(-1).say({ event: 'threads', stamp: '1.1' });
  FakeSocket.made.at(-1).say({ event: 'threads', stamp: '1.2' });
  second.resolve();
  await settled();
  first.resolve();
  await settled();
  FakeSocket.made.at(-1).hangUp(1006);
  t.mock.timers.tick(1000);
  assert.match(FakeSocket.made.at(-1).url, /since=1\.2$/);
  stop();
});

test('the page is told once when the server is lost and once when a connection reaches it again', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  t.mock.method(Math, 'random', () => 0.5);
  const told = [];
  const { stop, latest } = start({
    onDown: () => {
      told.push('down');
    },
    onUp: () => {
      told.push('up');
    },
  });
  latest().open();
  assert.deepEqual(told, [], 'the first connection is not news');
  latest().hangUp(1006);
  assert.deepEqual(told, ['down']);
  t.mock.timers.tick(1000);
  latest().hangUp(1006);
  t.mock.timers.tick(2000);
  assert.deepEqual(told, ['down'], 'a refused retry does not repeat it');
  latest().open();
  assert.deepEqual(told, ['down', 'up']);
  stop();
});

test('a server that closes to update is asked for often, and called stopped only once the tab gives up', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  t.mock.method(Math, 'random', () => 0.5);
  const told = [];
  const { stop, latest } = start({
    onDown: (why) => {
      told.push(why);
    },
    onUp: () => {
      told.push('up');
    },
  });
  latest().open();
  latest().hangUp(4503);
  for (const wait of [1000, 2000, 4000]) {
    t.mock.timers.tick(wait);
    latest().hangUp(1006);
  }
  const before = FakeSocket.made.length;
  t.mock.timers.tick(5000);
  assert.equal(FakeSocket.made.length, before + 1, 'never more than five seconds apart');
  assert.deepEqual(told, ['updating'], 'a refused retry does not change why it is gone');
  latest().open();
  assert.deepEqual(told, ['updating', 'up']);

  latest().say({ event: '', stamp: '1.0' });
  latest().hangUp(4503);
  for (let tries = 0; tries < 60; tries += 1) {
    t.mock.timers.tick(5000);
    latest().hangUp(1006);
  }
  assert.deepEqual(told, ['updating', 'up', 'updating', 'stopped']);
  const made = FakeSocket.made.length;
  t.mock.timers.tick(60 * 60_000);
  assert.equal(FakeSocket.made.length, made, 'it no longer tries');
  stop();
});

test('a link that is gone or a tab that is refused is not the server being down', () => {
  const told = [];
  const { stop, latest } = start({
    onDown: () => {
      told.push('down');
    },
  });
  latest().open();
  latest().hangUp(4404);
  assert.deepEqual(told, []);
  stop();
  const busy = start({
    onDown: () => {
      told.push('down');
    },
  });
  busy.latest().open();
  busy.latest().hangUp(4429, 'Too many tabs');
  assert.deepEqual(told, []);
  busy.stop();
});
