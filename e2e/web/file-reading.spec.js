// A page's text that its file gives is neither sent nor saved: the place names the file's state, and whoever needs the
// text reads it from there again.
import fs from 'node:fs';
import path from 'node:path';
import { middleOf, pinsOf } from '../lib/pins.js';
import { expect, test } from '../lib/share-fixtures.js';
import { collaborator, editRecord, needsWifi, sharePanel, sourcesAskedBy, visit } from '../lib/sharing.js';

const page$ = ({ head = '', above = '', middle = '', extra = '' } = {}) => `<!doctype html>
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Orders</title>
<style>body { margin: 24px; font: 16px/1.6 system-ui; } p { margin: 0 0 24px; }</style>${head}
${above}
<p id="intro">Orders from the northern region rose again.</p>
${middle}
<p id="thing">Returns stayed flat for seven weeks in a row.</p>
<p id="last">The spring review is next.</p>
${extra}`;

const NOSCRIPT = '<noscript><p>Scripts are off</p><img alt="A chart"></noscript>';
// Read with scripts off, the open div swallows the end of the noscript, and all that follows with it.
const BROKEN_NOSCRIPT = '<noscript><div>Turn scripts on</noscript>';

const DRAWN = `<div id="drawn"></div>
<script>
  const drawn = document.createElement('p');
  drawn.id = 'figure';
  drawn.textContent = 'Drawn total of all parcels';
  document.getElementById('drawn').append(drawn);
</script>`;
const REWRITTEN = `<script>document.getElementById('intro').textContent = 'Orders were counted by a script.';</script>`;

// A click rewrites words the file has, long after the page has loaded.
const FLIP = `<button id="flip" onclick="document.getElementById('intro').textContent = 'Orders fell.'">Flip</button>`;
const FOLDED = '<details id="more"><summary>More</summary><p id="inside">Parcels were weighed twice.</p></details>';

const filesIn = (sandbox, pageId, folder) => {
  const dir = path.join(sandbox.env.FUSEN_HOME, 'pages', pageId, folder);
  return fs.existsSync(dir) ? fs.readdirSync(dir) : [];
};

// What the tab sends with each new comment.
function sentBy(tab) {
  const sent = [];
  tab.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/comments')) {
      sent.push(request.postDataJSON());
    }
  });
  return sent;
}

async function openPage(site, page, html) {
  await page.setViewportSize({ width: 1280, height: 800 });
  site.write('page.html', html);
  const review = await site.open('page.html');
  return { review, pins: pinsOf(review), sent: sentBy(page) };
}

const placesOf = async (sandbox, pageId) => {
  const record = await sandbox.api(`/api/pages/${pageId}`);
  return record.places;
};

const wordOf = (pins) => () => pins.wordBox('#thing', 'seven');

async function commentOnWord(pins, body = 'On seven') {
  return pins.commentAt(middleOf(await wordOf(pins)()), body);
}

async function expectNamed(sandbox, review, sent, thread) {
  expect(sent.at(-1).reading, 'no pieces go up').toBeUndefined();
  expect(sent.at(-1).place.file).toMatch(/^[\da-z]+$/);
  const places = await placesOf(sandbox, review.pageId);
  expect(places[thread.id]).toMatchObject({ file: sent.at(-1).place.file });
  expect(places[thread.id].reading).toBeUndefined();
  expect(filesIn(sandbox, review.pageId, 'readings')).toEqual([]);
  expect(filesIn(sandbox, review.pageId, 'sources')).toEqual([`${places[thread.id].source}.html`]);
}

async function expectCarried(sandbox, review, sent, thread) {
  expect(Array.isArray(sent.at(-1).reading), 'the pieces go up').toBe(true);
  expect(sent.at(-1).place.file).toBeUndefined();
  const places = await placesOf(sandbox, review.pageId);
  expect(places[thread.id].file).toBeUndefined();
  expect(filesIn(sandbox, review.pageId, 'readings')).toEqual([`${places[thread.id].reading}.json`]);
}

const FROM_THE_FILE = {
  'a page without scripts': page$(),
  'a page with markup in a noscript': page$({ middle: NOSCRIPT }),
  'a page whose script adds elements and leaves the file’s words alone': page$({ extra: DRAWN }),
  'the same with markup in a noscript': page$({ middle: NOSCRIPT, extra: DRAWN }),
};

for (const [name, html] of Object.entries(FROM_THE_FILE)) {
  test(`on ${name}, a comment names the file and uploads no pieces`, async ({ site, sandbox, page }) => {
    const { review, pins, sent } = await openPage(site, page, html);

    const thread = await commentOnWord(pins);

    await expectNamed(sandbox, review, sent, thread);
    const asked = sourcesAskedBy(page);
    await review.open();
    await pins.expectPinIn(1, wordOf(pins), 1);
    expect(asked, 'the page shown is read for itself').toEqual([]);
  });
}

const NOT_FROM_THE_FILE = {
  'a page with broken markup in a noscript': page$({ middle: BROKEN_NOSCRIPT }),
  // Before the body has started, a parser that reads the noscript ends the head at its first paragraph.
  'a page with markup in a noscript above its body': page$({ above: NOSCRIPT }),
  'a page whose script rewrites words the file has': page$({ extra: REWRITTEN }),
};

for (const [name, html] of Object.entries(NOT_FROM_THE_FILE)) {
  test(`on ${name}, a comment carries its pieces`, async ({ site, sandbox, page }) => {
    const { review, pins, sent } = await openPage(site, page, html);

    const thread = await commentOnWord(pins);

    await expectCarried(sandbox, review, sent, thread);
    await review.open();
    await pins.expectPinIn(1, wordOf(pins), 1);
  });
}

test('a comment on a thing a script drew carries its pieces', async ({ site, sandbox, page }) => {
  const { review, pins, sent } = await openPage(site, page, page$({ extra: DRAWN }));

  const thread = await pins.commentAt(middleOf(await pins.boxOf('#figure')), 'On the drawn total');

  await expectCarried(sandbox, review, sent, thread);
  await review.open();
  await pins.expectPinIn(1, () => pins.boxOf('#figure'), 1);
});

test('after an edit the pin is on its thing, and the place names the new file', async ({ site, sandbox, page }) => {
  const { review, pins, sent } = await openPage(site, page, page$());
  const thread = await commentOnWord(pins);
  const before = await placesOf(sandbox, review.pageId);

  site.write('page.html', page$({ above: '<h2>New this week</h2><p>A section that was not there.</p>' }));

  await expect
    .poll(async () => {
      const places = await placesOf(sandbox, review.pageId);
      return places[thread.id].source;
    })
    .not.toBe(before[thread.id].source);
  await expect(review.frame.locator('h2')).toBeVisible();
  await pins.expectPinIn(1, wordOf(pins), 1);
  const after = await placesOf(sandbox, review.pageId);
  expect(after[thread.id].file).not.toBe(sent[0].place.file);
  expect(after[thread.id].reading).toBeUndefined();
  expect(after[thread.id].memory.was, 'it was found by the pieces of the older file').not.toEqual([]);
  await expect.poll(() => filesIn(sandbox, review.pageId, 'sources')).toEqual([`${after[thread.id].source}.html`]);
  expect(filesIn(sandbox, review.pageId, 'readings')).toEqual([]);
});

const EDITED = page$({ above: '<h2>Edited meanwhile</h2>' });

// The file is edited just before the tab's request of this kind goes out.
async function editBefore(site, page, url, method) {
  await page.route(url, async (route) => {
    if (route.request().method() === method) {
      site.write('page.html', EDITED);
    }
    await route.fallback();
  });
}

for (const [when, url, method] of [
  ['the file’s HTML is asked for', '**/sources/*', 'GET'],
  ['the comment is posted', '**/comments', 'POST'],
]) {
  test(`a file edited as ${when} costs nothing: the comment carries its pieces`, async ({ site, page }) => {
    const { review, pins, sent } = await openPage(site, page, page$());
    await editBefore(site, page, url, method);

    const thread = await commentOnWord(pins);

    expect(Array.isArray(sent.at(-1).reading), 'the pieces go up').toBe(true);
    expect(thread).toBeTruthy();
    await expect(review.frame.locator('h2')).toBeVisible();
    await pins.expectPinIn(1, wordOf(pins), 1);
    await expect(page.getByText('Something went wrong')).toHaveCount(0);
  });
}

test('a place whose file gives other pieces costs only its own comment its pin', async ({ site, sandbox, page }) => {
  const { review, pins } = await openPage(site, page, page$());
  const fine = await commentOnWord(pins, 'Stays');
  const lost = await pins.commentAt(middleOf(await pins.wordBox('#last', 'spring')), 'Loses its reading');
  const kept = await pins.pointOf(1);
  await sandbox.fusen(['stop']);
  editRecord(sandbox, review.pageId, (record) => {
    record.places[lost.id].file = 'nothing';
  });
  await sandbox.serve();

  await review.open();

  await pins.expectPinAt(1, () => kept, 0);
  await expect(review.pins).toHaveCount(1);
  await page.getByRole('button', { name: /^Comments, 2 open/ }).click();
  await expect(page.getByRole('button', { name: 'Its spot on the page wasn’t saved' })).toHaveCount(1);
  const places = await placesOf(sandbox, review.pageId);
  expect(places[fine.id].file).toBeTruthy();
  expect(places[lost.id].file, 'nothing is taken in its stead').toBe('nothing');
});

test('a comment that names the file gets its pin in a tab where a click has rewritten the file’s words', async ({
  site,
  sandbox,
  page,
}) => {
  const { review, pins } = await openPage(site, page, page$({ extra: FLIP }));
  await review.frame.locator('#flip').click();
  await expect(review.frame.locator('#intro')).toHaveText('Orders fell.');

  await review.leaveElsewhere('From a tab that shows the file as it is', { on: '#thing' });

  await expect(review.pins).toHaveCount(1);
  await pins.expectPinIn(1, () => pins.boxOf('#thing'));
  const [place] = Object.values(await placesOf(sandbox, review.pageId));
  expect(place.file, 'it names the file').toBeTruthy();
});

test('a part that is folded away when the file is edited is remembered on the new file all the same', async ({
  site,
  sandbox,
  page,
}) => {
  const { review, pins } = await openPage(site, page, page$({ extra: FOLDED }));
  await review.frame.locator('#more summary').click();
  const thread = await pins.commentAt(middleOf(await pins.wordBox('#inside', 'weighed')), 'Twice?');
  const sourceOf = async () => {
    const places = await placesOf(sandbox, review.pageId);
    return places[thread.id].source;
  };
  const before = await sourceOf();

  site.write('page.html', page$({ above: '<p id="new">A new line on top.</p>', extra: FOLDED }));
  await expect(review.frame.locator('#new')).toBeVisible();
  await expect(review.frame.locator('#inside')).toBeHidden();

  await expect.poll(sourceOf, 'its place is of the new file').not.toBe(before);
  await review.frame.locator('#more summary').click();
  await pins.expectPinIn(1, () => pins.wordBox('#inside', 'weighed'), 1);
});

const guestView = (guest) => {
  const review = {
    page: guest,
    frame: guest.frameLocator('#fusen-page'),
    pin: (number) => guest.getByRole('button', { name: `Comment ${number}`, exact: true }),
  };
  return pinsOf(review);
};

async function shared(site, sandbox, page, html) {
  const opened = await openPage(site, page, html);
  await needsWifi(sandbox, opened.review.pageId);
  const share = sharePanel(page);
  await share.open();
  const link = await share.turnOn('Same wifi');
  await share.close();
  return { ...opened, link };
}

async function guestComments(join, link) {
  const tab = await join();
  const sent = sentBy(tab);
  const asked = sourcesAskedBy(tab);
  await visit(tab, link);
  const guest = collaborator(tab);
  await guest.comment('From a guest', { on: '#thing', name: 'Ana' });
  return { tab, sent, asked };
}

test('a comment on a copy that an older fusen published, which does not name its state, is kept with no pin', async ({
  site,
  sandbox,
  page,
  join,
}) => {
  const { review, link } = await shared(site, sandbox, page, page$());
  const tab = await join();
  await tab.route('**/_fusen/probe.js', async (route) => {
    const response = await route.fetch();
    const script = await response.text();
    const unnamed = "delete document.querySelector('script[data-fusen-probe]').dataset.fusenFile;";
    await route.fulfill({ response, body: `${unnamed}\n${script}` });
  });
  await visit(tab, link);
  const guest = collaborator(tab);

  await guest.compose('#thing');
  await guest.card.getByRole('textbox', { name: 'Your name' }).fill('Ana');
  await guest.card.getByRole('textbox', { name: 'Comment' }).fill('From an old copy');
  await guest.card.getByRole('button', { name: 'Comment', exact: true }).click();

  await expect.poll(() => review.thread('From an old copy')).toBeTruthy();
  expect(await placesOf(sandbox, review.pageId)).toEqual({});
  await expect(page.getByRole('button', { name: /^Comments, 1 open/ })).toBeVisible();
  await expect(review.pins).toHaveCount(0);
});

async function expectGuestCarried(sandbox, review, { sent, asked }) {
  await expect.poll(() => filesIn(sandbox, review.pageId, 'readings')).toHaveLength(1);
  expect(Array.isArray(sent.at(-1).reading), 'the pieces go up').toBe(true);
  expect(sent.at(-1).place.file).toBeUndefined();
  expect(asked, 'a link is given no source').toEqual([]);
}

test('a wifi guest’s comment names the file, and everyone sees its pin', async ({ site, sandbox, page, join }) => {
  const { review, pins, link } = await shared(site, sandbox, page, page$());

  const { sent, asked } = await guestComments(join, link);

  expect(sent.at(-1).reading, 'no pieces go up').toBeUndefined();
  expect(sent.at(-1).place.file).toMatch(/^[\da-z]+$/);
  expect(filesIn(sandbox, review.pageId, 'readings')).toEqual([]);
  await pins.expectPinIn(1, () => pins.boxOf('#thing'), 1);
  const second = await join();
  const askedLater = sourcesAskedBy(second);
  await visit(second, link);
  const theirs = guestView(second);
  await theirs.expectPinIn(1, () => theirs.boxOf('#thing'), 1);
  expect(asked, 'the tab that commented asked for no source').toEqual([]);
  expect(askedLater, 'nor did the one that opened on a pin').toEqual([]);

  site.write('page.html', EDITED);

  await expect(review.frame.locator('h2')).toBeVisible();
  await pins.expectPinIn(1, () => pins.boxOf('#thing'), 1);
});

test('a guest on a copy that differs from the file still names it', async ({ site, sandbox, page, join }) => {
  site.write(
    'dot.svg',
    '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8"/></svg>',
  );
  site.write('look.css', '#intro { background: url("dot.svg") no-repeat; padding-left: 16px; }');
  const html = page$({ head: '<link rel="stylesheet" href="look.css">', above: '<img src="dot.svg" alt="A dot">' });
  const { review, pins, link } = await shared(site, sandbox, page, html);
  const [copy] = filesIn(sandbox, review.pageId, 'versions');
  const dir = path.join(sandbox.env.FUSEN_HOME, 'pages', review.pageId, 'versions');
  expect(fs.readFileSync(path.join(dir, copy), 'utf8')).toContain('data:image/svg+xml');

  const { sent } = await guestComments(join, link);

  expect(sent.at(-1).reading, 'no pieces go up').toBeUndefined();
  expect(filesIn(sandbox, review.pageId, 'readings')).toEqual([]);
  await pins.expectPinIn(1, () => pins.boxOf('#thing'), 1);
});

test('the owner finds a guest’s thing on a newer page by the kept file', async ({ site, sandbox, page, join }) => {
  const { review, pins, link } = await shared(site, sandbox, page, page$());
  await guestComments(join, link);
  await pins.expectPinIn(1, () => pins.boxOf('#thing'), 1);
  const [id] = Object.keys(await placesOf(sandbox, review.pageId));
  const before = await placesOf(sandbox, review.pageId);

  site.write('page.html', page$().replace('seven weeks', 'nine weeks'));

  await expect
    .poll(async () => {
      const places = await placesOf(sandbox, review.pageId);
      return places[id].source;
    })
    .not.toBe(before[id].source);
  const after = await placesOf(sandbox, review.pageId);
  expect(after[id].memory.was.join(' '), 'it was found by the pieces of the copy’s file').toContain('seven');
  await pins.expectPinIn(1, () => pins.boxOf('#thing'), 1);
});

// Runs in the tab: from its document's `hold` to its `letthrough`, the tab does not hear that its frame has another
// document. How much it has not heard is on its root element.
function holdNewDocuments() {
  if (globalThis.self !== globalThis.top) {
    return;
  }
  let isHolding = false;
  const held = [];
  globalThis.addEventListener('message', (event) => {
    if (!isHolding || !['ready', 'leave'].includes(event.data?.fusen)) {
      return;
    }
    event.stopImmediatePropagation();
    held.push(event);
    globalThis.document.documentElement.dataset.held = String(held.length);
  });
  const keepFromShell = (event) => {
    if (isHolding) {
      event.stopPropagation();
    }
  };
  const letThrough = () => {
    isHolding = false;
    for (const { data, origin, source } of held.splice(0)) {
      globalThis.dispatchEvent(new MessageEvent('message', { data, origin, source }));
    }
  };
  globalThis.document.addEventListener('load', keepFromShell, { capture: true });
  globalThis.document.addEventListener('hold', () => {
    isHolding = true;
  });
  globalThis.document.addEventListener('letthrough', letThrough);
}

// Counts the threads the page that is framed now is told of.
const countThreadsTold = (review) =>
  review.frame.locator('html').evaluate((html) => {
    const win = html.ownerDocument.defaultView;
    win.addEventListener('message', ({ data }) => {
      if (data?.fusen === 'threads') {
        html.dataset.told = String(data.threads.length);
      }
    });
  });

test('threads sent for the state before are not taken by the page as it is now', async ({
  site,
  sandbox,
  page,
  join,
}) => {
  await page.addInitScript(holdNewDocuments);
  const { review, pins, link } = await shared(site, sandbox, page, page$());
  const { tab } = await guestComments(join, link);
  await pins.expectPinIn(1, () => pins.boxOf('#thing'), 1);
  const before = await placesOf(sandbox, review.pageId);
  const [id] = Object.keys(before);

  const root = page.locator('html');
  await root.dispatchEvent('hold');
  site.write('page.html', page$().replace('seven weeks', 'nine weeks'));
  await expect(root).toHaveAttribute('data-held');
  await countThreadsTold(review);
  await collaborator(tab).comment('Meanwhile', { on: '#intro' });
  await expect(review.frame.locator('html')).toHaveAttribute('data-told', '2');
  await root.dispatchEvent('letthrough');

  await expect
    .poll(async () => {
      const places = await placesOf(sandbox, review.pageId);
      return places[id].source;
    })
    .not.toBe(before[id].source);
  const after = await placesOf(sandbox, review.pageId);
  expect(after[id].memory.was.join(' '), 'it was found by the pieces of the copy’s file').toContain('seven');
});

test('a guest on a page whose script rewrites words the file has carries the pieces', async ({
  site,
  sandbox,
  page,
  join,
}) => {
  const { review, link } = await shared(site, sandbox, page, page$({ extra: REWRITTEN }));

  const guest = await guestComments(join, link);

  await expectGuestCarried(sandbox, review, guest);
});

test('a guest on a copy published without a check carries the pieces', async ({ site, sandbox, page, join }) => {
  const { review, pins, link } = await shared(site, sandbox, page, page$());
  await sandbox.fusen(['stop']);
  editRecord(sandbox, review.pageId, (record) => {
    for (const version of record.versions) {
      delete version.fileCheck;
    }
  });
  await sandbox.serve();
  await review.open();

  const guest = await guestComments(join, link);

  await expectGuestCarried(sandbox, review, guest);
  await pins.expectPinIn(1, () => pins.boxOf('#thing'), 1);
});
