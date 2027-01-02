import { BESIDE } from '../lib/page-text.js';
import { expect, test } from '../lib/web-fixtures.js';

const CAUSE = '<p id="cause">The tax service added a second lookup on 12 December.</p>';

const report = ({ number = '840 ms', note = 'up 22% on November', cause = CAUSE } = {}) =>
  `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><title>Latency</title>
<style>
  body { margin: 40px; font: 16px/1.6 system-ui; }
  .stat { display: inline-block; padding: 20px; border: 1px solid #999; border-radius: 12px; }
  .stat b { display: block; font-size: 28px; }
  p { margin: 40px 0; }
</style>
<h1>Checkout latency</h1>
<div class="stat" id="p95"><small>p95 latency</small><b>${number}</b><em>${note}</em></div>
${cause}
<p id="next">Next we cache the tax answer per cart.</p>`;

const ASK = 'Show the last 7 days here';
const OTHER = 'And the next step?';
const LATER = 'One more';
const GIVE = 2;

const kindOf = (photo) => (photo.isGap ? 'gap' : 'photo');

// What the thread's first message and each of its answers has: a photo, one of a gap, or none.
async function photosOf(review) {
  const { photo, changes = [], replies } = await review.thread(ASK);
  const madeBy = ({ id }) => changes.find((change) => change.answer === id)?.photo;
  return [photo, ...replies.map((reply) => madeBy(reply))].map((taken) => (taken ? kindOf(taken) : 'none'));
}

async function openWithComment(site, { on = '#p95 b', cause } = {}) {
  site.write('report.html', report({ cause }));
  const review = await site.open('report.html');
  await review.leave(ASK, { on, mode: 'Comment' });
  await expect.poll(() => photosOf(review), 'a first photo').toEqual(['photo']);
  return { review, asked: await review.thread(ASK) };
}

// A change keeps both of its photos in the card, and shows one.
const shownLens = (review) => review.card.locator('.views .lens:not(.off)');
const shownPhoto = (review) => shownLens(review).locator('img');
const isLoaded = (image) => image.complete && image.naturalWidth > 0;

test('a thread shows a photo from when it was commented, with its thing marked', async ({ site }) => {
  const { review, asked } = await openWithComment(site);
  const { photo } = asked;
  const thing = await review.frame.locator('#p95 b').boundingBox();
  expect(photo.width).toBeGreaterThanOrEqual(520);
  expect(photo.height).toBeGreaterThanOrEqual(312);
  expect(Math.abs(photo.mark.width * photo.width - thing.width), 'the mark is as wide as the thing').toBeLessThan(GIVE);
  expect(Math.abs(photo.mark.height * photo.height - thing.height), 'and as high').toBeLessThan(GIVE);

  await review.showThread(1);
  const shot = review.card.locator('.shot');
  await expect(shot).toContainText('Photo from when the comment was made');
  await expect(review.card.locator('.lens .mark')).toBeHidden();
  await review.card.getByRole('button', { name: 'Show or hide the photo' }).click();
  await expect(shownPhoto(review)).toHaveAttribute('src', new RegExp(`/photos/${photo.id}$`));
  await expect.poll(() => shownPhoto(review).evaluate(isLoaded), 'the photo is served').toBe(true);
  await expect(shownLens(review).locator('.mark')).toBeVisible();
  await expect(review.card.getByRole('button', { name: 'Before' })).toHaveCount(0);
});

test('an answer gets a photo only when the commented part changed', async ({ site, agent }) => {
  const { review, asked } = await openWithComment(site);

  await agent.reply(asked.id, 'Which 7 days: the calendar week?');
  site.write('report.html', report({ number: '610 ms', note: 'down 27% on last week' }));
  await agent.reply(asked.id, 'Switched the card to the last 7 days.');
  await expect.poll(() => photosOf(review)).toEqual(['photo', 'none', 'photo']);

  await review.showThread(1);
  const answered = await review.thread(ASK);
  const [first, changed] = [asked.photo, answered.changes[0].photo];
  await expect(review.card.getByRole('button', { name: 'Changed' })).toHaveAttribute('aria-pressed', 'true');
  await expect(review.card.getByRole('button', { name: 'Before' })).toHaveAttribute('aria-pressed', 'true');
  await expect(shownPhoto(review)).toHaveAttribute('src', new RegExp(`/photos/${first.id}$`));
  await review.card.getByRole('button', { name: 'After' }).click();
  await expect(shownPhoto(review)).toHaveAttribute('src', new RegExp(`/photos/${changed.id}$`));
  expect(changed.says).not.toBe(first.says);

  site.write('report.html', report({ number: '590 ms', note: 'down 27% on last week' }));
  await agent.reply(asked.id, 'Took the number of a later run.');
  await expect.poll(() => photosOf(review)).toEqual(['photo', 'none', 'photo', 'photo']);
  await review.showThread(1);
  await expect(review.card.getByRole('button', { name: 'Change 1' })).toHaveAttribute('aria-pressed', 'false');
  await expect(review.card.getByRole('button', { name: 'Change 2' })).toHaveAttribute('aria-pressed', 'true');
  await expect(review.card.locator('.stepper')).toContainText('Change 2 of 2');
  await review.card.getByRole('button', { name: 'Change 1' }).click();
  await expect(shownPhoto(review)).toHaveAttribute('src', new RegExp(`/photos/${first.id}$`));

  await review.card.getByRole('button', { name: 'Open big' }).click();
  const big = review.page.getByRole('dialog', { name: 'Before and after' });
  await expect(big.locator('.lens img')).toHaveCount(2);
  await review.page.keyboard.press('Escape');
  await expect(big).toHaveCount(0);
  await expect(review.card).toBeVisible();
});

test('the answer that removed the thing shows where it was', async ({ site, agent }) => {
  const { review, asked } = await openWithComment(site, { on: '#cause' });

  site.write('report.html', report({ cause: '' }));
  await agent.reply(asked.id, 'Removed it until we have numbers.');
  await expect.poll(() => photosOf(review)).toEqual(['photo', 'gap']);

  await review.showThread(1);
  await expect(review.card.getByRole('button', { name: 'Removed or moved' })).toBeVisible();
  await review.card.getByRole('button', { name: 'After' }).click();
  await expect(shownLens(review).locator('.gapmark')).toBeVisible();
});

// How many changes each of these threads has.
const countsOf = async (review, ...bodies) => {
  const threads = await Promise.all(bodies.map((body) => review.thread(body)));
  return threads.map((thread) => thread.changes?.length ?? 0);
};

const hasPhoto = async (review, body) => {
  const thread = await review.thread(body);
  return Boolean(thread.photo);
};

// A comment on the cause, and one on the next step, which the tests rewrite to know that the page has been looked at:
// photos are taken one at a time, in the order of the threads.
async function openWithTwo(site, { cause } = {}) {
  const { review } = await openWithComment(site, { on: '#cause', cause });
  await review.leave(OTHER, { on: '#next', mode: 'Comment' });
  await expect.poll(() => hasPhoto(review, OTHER), 'a photo of the second').toBe(true);
  return review;
}

const REWORDED = '<p id="cause">A slow disk on the tax service, since 12 December.</p>';
const nextRewritten = (cause = CAUSE) => report({ cause }).replace('per cart', 'per region');

test('a part that is reworded by hand gets a photo, once', async ({ site, page }) => {
  const review = await openWithTwo(site);

  site.write('report.html', report({ cause: REWORDED }));
  await expect.poll(() => countsOf(review, ASK, OTHER)).toEqual([1, 0]);
  await review.showThread(1);
  await expect(review.card.getByRole('button', { name: 'Before' })).toBeVisible();
  await expect(review.card.locator('.tag')).toHaveCount(0);
  await review.card.getByRole('button', { name: 'Open big' }).click();
  const big = page.getByRole('dialog', { name: 'Before and after' });
  await expect(big.locator('.lens img')).toHaveCount(2);
  await expect(big.locator('.vsaid')).toHaveCount(0);
  await page.keyboard.press('Escape');

  site.write('report.html', nextRewritten(REWORDED));
  await expect.poll(() => countsOf(review, ASK, OTHER)).toEqual([1, 1]);
});

test('an edit elsewhere on the page is no change', async ({ site }) => {
  const review = await openWithTwo(site);
  site.write('report.html', nextRewritten());
  await expect.poll(() => countsOf(review, ASK, OTHER)).toEqual([0, 1]);
});

// What the area around a thing shows differs from one window width to another, and what the thing says does not.
test('another window width is no change', async ({ site, page }) => {
  const review = await openWithTwo(site, { cause: BESIDE });

  await page.setViewportSize({ width: 700, height: 900 });
  await page.reload();
  await expect(review.pins).toHaveCount(2);
  await review.leave(LATER, { on: 'h1', mode: 'Comment' });
  await expect.poll(() => hasPhoto(review, LATER), 'the photos asked for at the load are taken').toBe(true);
  site.write('report.html', nextRewritten(BESIDE));

  await expect.poll(() => countsOf(review, ASK, OTHER)).toEqual([0, 1]);
});

// The agent answers and edits nothing: the window is all that differs from when the photo was taken.
test('an answer without an edit is no change, also in a resized window', async ({ site, page, agent }) => {
  const { review, asked } = await openWithComment(site, { on: '#cause', cause: BESIDE });

  await page.setViewportSize({ width: 700, height: 900 });
  await agent.reply(asked.id, 'It was one lookup per line item.');
  await review.leave(LATER, { on: 'h1', mode: 'Comment' });
  await expect.poll(() => hasPhoto(review, LATER), 'the photos asked for before are taken').toBe(true);

  expect(await countsOf(review, ASK)).toEqual([0]);
  await review.showThread(1);
  await expect(review.card.locator('.shot')).toContainText('Photo from when the comment was made');
  await expect(review.card.locator('.tag')).toHaveCount(0);
});

test('a removed part gets a photo of where it was, and another when it is back', async ({ site }) => {
  const { review } = await openWithComment(site, { on: '#cause' });

  site.write('report.html', report({ cause: '' }));
  await expect.poll(() => countsOf(review, ASK)).toEqual([1]);
  await review.showThread(1);
  await review.card.getByRole('button', { name: 'Show or hide the photo' }).click();
  await expect(review.card.locator('.shot')).toContainText('Removed or moved, before and after');

  site.write('report.html', report());
  await expect.poll(() => countsOf(review, ASK)).toEqual([2]);
  const { changes } = await review.thread(ASK);
  expect(changes.map(({ photo }) => kindOf(photo))).toEqual(['gap', 'photo']);
});

// A row of a table paints nothing of its own: it shows in its cells.
const rows = (row) => `<table><tbody><tr><td>Search</td></tr>${row}<tr><td>Mail</td></tr></tbody></table>`;

test('a table row that is removed gets a photo of where it was', async ({ site }) => {
  const { review } = await openWithComment(site, {
    on: '#cause td',
    cause: rows('<tr id="cause"><td>Checkout</td></tr>'),
  });

  site.write('report.html', report({ cause: rows('') }));

  await expect.poll(() => countsOf(review, ASK)).toEqual([1]);
  const { changes } = await review.thread(ASK);
  expect(kindOf(changes[0].photo)).toBe('gap');
});

const slowIn = (month) => `<p id="cause">The <span>tax service</span> was slow in ${month}.</p>`;

test('selected words that stay are no change, whatever else their sentence says now', async ({ site, page }) => {
  site.write('report.html', report({ cause: slowIn('May') }));
  const review = await site.open('report.html');
  await review.frame.getByText('The tax service was slow').dblclick({ position: { x: 12, y: 12 } });
  await page.getByRole('button', { name: 'Comment', exact: true }).click();
  await review.send(ASK, 'Comment');
  await expect(review.card).toHaveCount(0);
  await review.leave(OTHER, { on: '#next', mode: 'Comment' });
  await expect.poll(() => hasPhoto(review, OTHER), 'the first photos').toBe(true);
  const { anchor } = await review.thread(ASK);
  expect(anchor.quote.trim()).toBe('The');

  site.write('report.html', nextRewritten(slowIn('June')));

  await expect.poll(() => countsOf(review, ASK, OTHER)).toEqual([0, 1]);
  await expect(review.pin(1)).not.toHaveClass(/changed/);
});

// Both tabs photograph the change, each after the first photo, and the server keeps one.
test('two tabs on a page keep one photo of a change', async ({ site, page }) => {
  await openWithComment(site, { on: '#cause' });
  const held = [];
  const answers = [];
  await page.context().route('**/changes', async (route) => {
    held.push(route);
    if (held.length === 2) {
      await Promise.all(held.map((one) => one.continue()));
    }
  });
  page.context().on('response', (response) => {
    if (response.url().endsWith('/changes')) {
      answers.push(response.status());
    }
  });
  const other = await page.context().newPage();
  await other.goto(page.url());
  await expect(other.getByRole('button', { name: 'Comment 1', exact: true })).toBeVisible();

  site.write('report.html', report({ cause: REWORDED }));

  await expect.poll(() => answers.toSorted((a, b) => a - b)).toEqual([200, 409]);
});

const LONG = 'The tax service added a second lookup for every line item, '.repeat(3);
const picture = (color) =>
  `data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='200' height='80'%3E%3Crect width='200' height='80' fill='${color}'/%3E%3C/svg%3E`;

// What a reader sees change in a thing that the first words of its text don't show. The comment is on the thing itself:
// a box and a table have room beside their words, where a click lands on them.
const EDITS = [
  {
    name: 'a paragraph reworded far into it',
    tag: 'p',
    part: (end) => `<p id="cause">${LONG}${end}.</p>`,
    ends: ['On 12 December', 'On 3 January'],
  },
  {
    name: 'a cell of a commented table',
    tag: 'table',
    part: (owner) =>
      `<table id="cause" style="border-spacing: 60px"><tr><td>${LONG}</td><td>${owner}</td></tr><tr><td>Due</td><td>Friday</td></tr></table>`,
    ends: ['Payments', 'Checkout'],
  },
  {
    name: 'a number in a commented box',
    tag: 'div',
    part: (count) => `<div id="cause" style="height: 220px; border: 1px solid #999">${LONG}<b>${count}</b></div>`,
    ends: ['1,204', '1,310'],
  },
  {
    name: 'a picture with another source',
    tag: 'img',
    part: (color) => `<img id="cause" alt="Latency by week" src="${picture(color)}">`,
    ends: ['teal', 'navy'],
  },
];

for (const { name, tag, part, ends } of EDITS) {
  test(`${name} gets a photo, and an edit elsewhere none`, async ({ site }) => {
    const [before, after] = ends.map((end) => part(end));
    const review = await openWithTwo(site, { cause: before });

    site.write('report.html', nextRewritten(before));
    await expect.poll(() => countsOf(review, ASK, OTHER)).toEqual([0, 1]);

    site.write('report.html', nextRewritten(after));
    await expect.poll(() => countsOf(review, ASK, OTHER)).toEqual([1, 1]);
    const { anchor, changes } = await review.thread(ASK);
    expect([anchor.tag, kindOf(changes[0].photo)], 'the thing itself, still there').toEqual([tag, 'photo']);
  });
}

// A page that has only what these tests write: a part under comment, a note beside it in the file, and far below them a
// line whose rewrite gets its thread a photo, which tells that the tab has looked at the page since.
const sheet = ({ part, note = 'Owner: payments.', far = 'Next we cache per cart.' }) =>
  `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><title>Parts</title>
<style>body { margin: 0; padding: 40px; font: 16px/24px system-ui; } table { table-layout: fixed; width: 400px; }</style>
${part}
<p id="note">${note}</p>
<p id="far" style="margin-top: 400px">${far}</p>`;

const SENTENCE = 'The tax service added a second lookup, and every checkout since then has waited for it twice over.';
const sentence = (style = '') => `<p id="part" style="${style}">${SENTENCE}</p>`;

async function openSheet(site, part = sentence()) {
  site.write('report.html', sheet({ part }));
  const review = await site.open('report.html');
  await review.leave(ASK, { on: '#part' });
  await review.leave(OTHER, { on: '#far' });
  await expect.poll(() => hasPhoto(review, OTHER), 'the first photos').toBe(true);
  const [asked, other] = [await review.thread(ASK), await review.thread(OTHER)];
  return { review, asked, other };
}

// The photos a tab was asked for before this comment are taken before its own.
async function looked(review) {
  await review.leave(LATER, { on: '#note', mode: 'Comment' });
  await expect.poll(() => hasPhoto(review, LATER), 'the tab has looked').toBe(true);
}

async function expectChanged(review) {
  await review.showThread(1);
  await expect(review.card.getByRole('button', { name: 'Changed' })).toBeVisible();
  await expect(review.card.getByRole('button', { name: 'Before' })).toBeVisible();
  await expect(review.card.getByRole('button', { name: 'After' })).toBeVisible();
}

const table = (checkout) => `<table>
<tr><td id="checkout">${checkout}</td></tr>
<tr><td id="search">Search: 210 ms</td></tr>
</table>`;

test('an edit of the neighbouring row is no change of a row, also when its answer comes', async ({ site, agent }) => {
  site.write('report.html', sheet({ part: table('Checkout: 840 ms') }));
  const review = await site.open('report.html');
  await review.leave(ASK, { on: '#checkout' });
  await review.leave(OTHER, { on: '#search' });
  await review.leave('And the line below?', { on: '#far' });
  await expect.poll(() => hasPhoto(review, 'And the line below?'), 'the first photos').toBe(true);
  const [first, second] = [await review.thread(ASK), await review.thread(OTHER)];

  site.write('report.html', sheet({ part: table('Checkout: 610 ms') }));
  await agent.reply(first.id, 'Took the number of the last week.');
  await expect.poll(() => countsOf(review, ASK, OTHER)).toEqual([1, 0]);
  await agent.reply(second.id, 'Yes, the same week.');
  await looked(review);

  expect(await countsOf(review, ASK, OTHER)).toEqual([1, 0]);
  await review.showThread(2);
  await expect(review.card.locator('.shot')).toContainText('Photo from when the comment was made');
  await expect(review.card.locator('.tag')).toHaveCount(0);
  await expectChanged(review);
});

test('an answer after an edit elsewhere is no change in a window that wraps the part anew', async ({
  site,
  page,
  agent,
}) => {
  const { review, asked } = await openSheet(site);
  await page.goto('about:blank');
  site.write('report.html', sheet({ part: sentence(), note: 'Owner: checkout.' }));
  await agent.reply(asked.id, 'The note names the new owner.');

  await page.setViewportSize({ width: 700, height: 900 });
  await review.open();
  await looked(review);

  expect(await countsOf(review, ASK, OTHER)).toEqual([0, 0]);
});

// Runs in the tab: its root element lists the thread of each photo the page sends, also one the shell has no use for.
function notePhotos() {
  if (globalThis.self !== globalThis.top) {
    return;
  }
  const ids = [];
  globalThis.addEventListener('message', ({ data }) => {
    if (data?.fusen !== 'photo' || !data.photo) {
      return;
    }
    ids.push(data.id);
    globalThis.document.documentElement.dataset.photographed = ids.join(' ');
  });
}

test('an edit to a commented part is photographed once', async ({ site, page }) => {
  await page.addInitScript(notePhotos);
  const { review, asked } = await openSheet(site);
  const photographed = async () => {
    const ids = await page.locator('html').getAttribute('data-photographed');
    return ids.split(' ').filter((id) => id === asked.id).length;
  };
  const before = await photographed();

  site.write('report.html', sheet({ part: `<p id="part">${SENTENCE.replace('twice over', 'once')}</p>` }));
  await expect.poll(() => countsOf(review, ASK)).toEqual([1]);
  await looked(review);

  expect((await photographed()) - before).toBe(1);
});

const LINKED = `<style>a:hover { color: firebrick; }</style>
<p><a id="part" href="#note">The tax service report</a> names the second lookup.</p>`;
const HOVERED = 'rgb(178, 34, 34)';

const changesOfOther = async (review) => {
  const [count] = await countsOf(review, OTHER);
  return count;
};

test('a part under the pointer, with another colour there, is no change', async ({ site, page }) => {
  const { review } = await openSheet(site, LINKED);
  const link = review.frame.locator('#part');
  await link.hover();
  await expect(link).toHaveCSS('color', HOVERED);

  site.write('report.html', sheet({ part: LINKED, far: 'Next we cache per region.' }));
  await expect.poll(() => changesOfOther(review)).toBe(1);
  await page.mouse.move(0, 0);
  await expect(link).not.toHaveCSS('color', HOVERED);
  site.write('report.html', sheet({ part: LINKED, far: 'Next we cache per country.' }));
  await expect.poll(() => changesOfOther(review)).toBe(2);
  await looked(review);

  expect(await countsOf(review, ASK, OTHER)).toEqual([0, 2]);
});

test('a part that is only restyled gets no change, also when the agent answers: a known limit', async ({
  site,
  agent,
}) => {
  const { review, asked } = await openSheet(site);

  site.write('report.html', sheet({ part: sentence('color: firebrick') }));
  await agent.reply(asked.id, 'Made it stand out.');
  await expect(review.frame.locator('#part')).toHaveCSS('color', HOVERED);
  await looked(review);

  expect(await countsOf(review, ASK, OTHER)).toEqual([0, 0]);
});

test('a part that only another window wraps anew is no change', async ({ site, page, agent }) => {
  const { review, asked } = await openSheet(site);

  await page.setViewportSize({ width: 700, height: 900 });
  site.write('report.html', sheet({ part: sentence(), note: 'Owner: checkout.' }));
  await agent.reply(asked.id, 'The note names the new owner.');
  await expect(review.frame.locator('#note')).toHaveText('Owner: checkout.');
  await looked(review);

  expect(await countsOf(review, ASK, OTHER)).toEqual([0, 0]);
});

// The page's photo library never comes to its first load, so the first photo is still being taken when the file is
// written again and the page loads anew.
async function postAndRewrite({ site, page }, rewritten) {
  const held = [];
  await page.route('**/_fusen/vendor/snapdom.js', (route) => {
    held.push(route);
    return held.length > 1 ? route.continue() : null;
  });
  site.write('report.html', sheet({ part: sentence() }));
  const review = await site.open('report.html');
  await review.leave(ASK, { on: '#part' });
  await expect.poll(() => held.length, 'the first photo is being taken').toBe(1);
  expect(await hasPhoto(review, ASK)).toBe(false);

  site.write('report.html', sheet(rewritten));
  return review;
}

test('a first photo lost in a reload is taken of the next load, which changed something else', async ({
  site,
  page,
}) => {
  const review = await postAndRewrite({ site, page }, { part: sentence(), far: 'Next we cache per region.' });

  await expect.poll(() => hasPhoto(review, ASK)).toBe(true);
});

const LATE = [
  ['rewords the commented part', `<p id="part">${SENTENCE.replace('twice over', 'once')}</p>`],
  ['removes the commented part', ''],
];

for (const [name, part] of LATE) {
  test(`no first photo is taken late, after a write that ${name}`, async ({ site, page }) => {
    const review = await postAndRewrite({ site, page }, { part, note: 'Owner: checkout.' });
    await expect(review.frame.locator('#note')).toHaveText('Owner: checkout.');

    await looked(review);

    expect(await hasPhoto(review, ASK)).toBe(false);
  });
}

const TICKING = `<p id="part">Starting</p>
<script>
  let beat = 0;
  setInterval(() => {
    beat += 1;
    document.getElementById('part').textContent = 'Checked ' + beat + ' times since the page loaded';
  }, 20);
</script>`;

test('a part that a script keeps rewriting gets its first photo', async ({ site }) => {
  site.write('report.html', sheet({ part: TICKING }));
  const review = await site.open('report.html');
  await expect(review.frame.locator('#part')).toHaveText(/Checked/);

  await review.leave(ASK, { on: '#part' });

  await expect.poll(() => hasPhoto(review, ASK)).toBe(true);
});
