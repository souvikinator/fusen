import { expectMarked } from '../lib/page-text.js';
import { sharePanel } from '../lib/sharing.js';
import { expect, test } from '../lib/web-fixtures.js';

const reportWith = (version, end) => `<!doctype html><title>Latency RCA</title>
<style>body{font:16px/1.6 system-ui;margin:40px}.tall{height:1600px}</style>
<h1 id="title">Latency RCA ${version}</h1><p id="first">Latency went up.</p><p class="tall">Long section.</p><p>${end}</p>`;

test('an edit to the file reloads the page and shows what changed', async ({ site, page }) => {
  site.write('report.html', reportWith('v1', 'The end.'));
  const review = await site.open('report.html');
  await review.post({ body: 'Why?', anchor: { selector: '#first' } });
  await expect(review.pins).toHaveCount(1);

  site.write('report.html', reportWith('v2', 'The end. Fixed by rolling back.'));

  await expect(review.frame.locator('#title')).toHaveText('Latency RCA v2');
  const pill = page.locator('.pill .pill-main');
  await expect(pill).toContainText('2 changes');
  await pill.click();
  await expect(pill).toContainText('1 of 2');
  await pill.click();
  await expect(pill).toContainText('2 of 2');
  await expect.poll(review.scrolledTo, 'stepping through the changes scrolls to them').toBeGreaterThan(0);
  await expect(review.pins).toHaveCount(1);
  await expectMarked(review.frame, 'H1', 'P');
  await page.getByRole('button', { name: 'Hide the changes' }).click();
  await expect(page.locator('.pill')).toHaveCount(0);
});

const PARTS = `<!doctype html><title>Parts</title><link rel="stylesheet" href="style.css"><link rel="stylesheet" href="later.css">
<h1 id="title">Rollout</h1><p id="first">Latency went up.</p><iframe id="inner" src="inner.html"></iframe>`;

test('it reloads for the files it uses, one that was missing too, and for no other', async ({ site, page }) => {
  site.write('style.css', 'h1{color:rgb(200, 0, 0)}');
  site.write('inner.html', '<p>Frame version one</p>');
  site.write('report.html', PARTS);
  const review = await site.open('report.html');
  const heading = review.frame.locator('#title');
  const framed = review.frame.frameLocator('#inner').locator('p');
  await expect(heading).toHaveCSS('color', 'rgb(200, 0, 0)');
  await expect(framed).toHaveText('Frame version one');

  // Absence has nothing to wait for, so this gives fusen, which looks at the files four times a second, a while.
  const reload = page.waitForEvent('framenavigated', { timeout: 2000 });
  site.write('notes.log', 'something else happened');
  await expect(reload).rejects.toThrow('Timeout');

  site.write('style.css', 'h1{color:rgb(0, 128, 0)}');
  await expect(heading).toHaveCSS('color', 'rgb(0, 128, 0)');
  site.write('inner.html', '<p>Frame version two</p>');
  await expect(framed).toHaveText('Frame version two');
  site.write('later.css', '#first{font-weight:700}');
  await expect(review.frame.locator('#first')).toHaveCSS('font-weight', '700');
});

// A page that changes by itself: it fades in, a script counts, and a click shows another tab.
const LIVELY = `<style>@keyframes appear{from{opacity:0}to{opacity:1}} p{animation:appear 1s}</style>
<p id="count">Counting</p><button id="next">Costs</button><p id="plan">The plan.</p>
<p id="costs" style="display:none">The costs.</p>
<script>
  let count = 0;
  setInterval(() => { document.querySelector('#count').textContent = 'Counted to ' + (count += 1); }, 300);
  document.querySelector('#next').addEventListener('click', () => {
    document.querySelector('#plan').style.display = 'none';
    document.querySelector('#costs').style.display = 'block';
  });
</script>`;

// Holds back fusen's own script in the page until the page has counted on, as a slow computer or connection does.
const holdFusenBack = (page, count) =>
  page.route('**/_fusen/probe.js', async (route) => {
    await expect(count).toHaveText(/^Counted to/);
    await route.continue();
  });

// fusen gives the page room for its bar only after its first look at it.
const untilFusenLooked = (review) => expect(review.frame.locator('html')).toHaveAttribute('style', /--fusen-room/);

const untilItCountsOn = async (count) => {
  const seen = await count.textContent();
  await expect(count).not.toHaveText(seen);
};

for (const { when, isSlow } of [
  { when: 'loads quickly', isSlow: false },
  { when: 'has counted on before fusen looks at it', isSlow: true },
]) {
  test(`what a page changes by itself never counts as a change, only the edit does: it ${when}`, async ({
    site,
    sandbox,
    page,
  }) => {
    site.write('report.html', reportWith('v1', 'The end.') + LIVELY);
    const review = await site.open('report.html');
    const share = sharePanel(page);
    await share.open();
    await share.turnOn('Same wifi');
    await share.close();
    const count = review.frame.locator('#count');
    const useThePage = async () => {
      await review.frame.locator('#next').click();
      await expect(review.frame.locator('#costs')).toBeVisible();
      await untilItCountsOn(count);
    };
    await useThePage();
    if (isSlow) {
      await holdFusenBack(page, count);
    }

    // fusen loads the page again when it is back, in case the file was edited meanwhile.
    await sandbox.fusen(['stop', '--updating']);
    await expect(page.locator('.toast').filter({ hasText: 'fusen is updating' })).toBeVisible();
    await sandbox.serve();
    await expect(review.frame.locator('#plan')).toBeVisible();
    await untilFusenLooked(review);
    await expectMarked(review.frame);
    await expect(page.locator('.pill')).toHaveCount(0);

    await useThePage();
    site.write('report.html', reportWith('v2', 'The end.') + LIVELY);
    await expect(review.frame.locator('#title')).toHaveText('Latency RCA v2');
    await expect(share.pill).toContainText('1 change');
    await expectMarked(review.frame, 'H1');
  });
}

test('an edit to a part the page itself keeps changing is marked, wherever that part moved to', async ({
  site,
  page,
}) => {
  site.write('report.html', reportWith('v1', 'The end.') + LIVELY);
  const review = await site.open('report.html');
  const count = review.frame.locator('#count');
  await untilItCountsOn(count);
  await holdFusenBack(page, count);

  const withNote = `${reportWith('v1', 'The end.')}<h2>Rolled back at 15:40.</h2>${LIVELY}`;
  site.write('report.html', withNote);
  await expect(review.frame.locator('h2')).toBeVisible();
  await expectMarked(review.frame, 'H2');

  await untilItCountsOn(count);
  site.write('report.html', withNote.replace('Counting', 'Counting the requests'));
  await expect(page.locator('.pill .pill-main')).toContainText('1 change');
  await expectMarked(review.frame, 'P');
  await expect(review.frame.locator('[data-fusen-changed]')).toHaveText(/^Counted to/);
});

// A script writes the number from its data, once, over what the file says there.
const filledIn = (total) => `<!doctype html><title>Costs</title><h1>Costs</h1><p id="total">Loading</p>
<script>document.querySelector('#total').textContent = '${total} dollars';</script>`;

test('an edit to the data a page fills itself in with is marked', async ({ site }) => {
  site.write('costs.html', filledIn(120));
  const review = await site.open('costs.html');
  await expect(review.frame.locator('#total')).toHaveText('120 dollars');

  site.write('costs.html', filledIn(180));

  await expect(review.frame.locator('#total')).toHaveText('180 dollars');
  await expectMarked(review.frame, 'P');
});

const clockDrawnByScript = (title) => `<!doctype html><title>Status</title><h1>${title}</h1><div id="box"></div>
<script>
  let ticks = 0;
  const draw = () => { document.querySelector('#box').innerHTML = '<p id="count">Counted to ' + (ticks += 1) + '</p>'; };
  setInterval(draw, 300);
</script>`;

test('fusen coming back marks nothing on a page nobody edited, and the edit made meanwhile', async ({
  site,
  sandbox,
  page,
}) => {
  site.write('status.html', clockDrawnByScript('Status'));
  const review = await site.open('status.html');
  const count = review.frame.locator('#count');
  await untilItCountsOn(count);
  await holdFusenBack(page, count);
  const restart = async (heading) => {
    await sandbox.fusen(['stop', '--updating']);
    await expect(page.locator('.toast').filter({ hasText: 'fusen is updating' })).toBeVisible();
    site.write('status.html', clockDrawnByScript(heading));
    const ready = page.waitForEvent('framenavigated');
    await sandbox.serve();
    await ready;
    await untilFusenLooked(review);
  };

  await restart('Status');
  await expectMarked(review.frame);
  await expect(page.locator('.pill')).toHaveCount(0);

  await restart('Status at noon');
  await expect(review.frame.locator('h1')).toHaveText('Status at noon');
  await expect(review.frame.locator('h1[data-fusen-changed]')).toHaveCount(1);
});

const drawnOnLoad = (title) => `<!doctype html><title>Costs</title><h1>Costs</h1><div id="chart"></div>
<script>addEventListener('load', () => { document.querySelector('#chart').innerHTML = '<h2>${title}</h2>'; });</script>`;

test('an edit to what a page draws once it has loaded is marked too', async ({ site }) => {
  site.write('costs.html', drawnOnLoad('Costs in May'));
  const review = await site.open('costs.html');
  await expect(review.frame.locator('h2')).toHaveText('Costs in May');

  site.write('costs.html', drawnOnLoad('Costs in June'));

  await expect(review.frame.locator('h2')).toHaveText('Costs in June');
  await expectMarked(review.frame, 'H2');
});

const votes = (title, answers) =>
  `<!doctype html><title>Votes</title><h1>${title}</h1><table>${answers
    .map(([team, answer]) => `<tr><td>${team}</td><td id="${team}">${answer}</td></tr>`)
    .join('')}</table>`;
const ANSWERS = ['no', 'yes', 'no', 'yes', 'no', 'yes'].map((answer, team) => [`team${team}`, answer]);
const withAnswers = (changes) => ANSWERS.map(([team, answer]) => [team, changes[team] ?? answer]);

test('an edit to what reads like other parts of the page is marked where it was made', async ({ site, page }) => {
  site.write('votes.html', votes('Votes', ANSWERS));
  const review = await site.open('votes.html');
  await expect(review.frame.locator('#team0')).toHaveText('no');

  site.write('votes.html', votes('Votes', withAnswers({ team0: 'yes' })));

  await expect(page.locator('.pill .pill-main')).toContainText('1 change');
  await expect(review.frame.locator('[data-fusen-changed]')).toHaveId('team0');
});

test('two edits that leave as many of each answer as before both count', async ({ site, page }) => {
  site.write('votes.html', votes('Votes', ANSWERS));
  const review = await site.open('votes.html');
  await expect(review.frame.locator('#team0')).toHaveText('no');

  site.write('votes.html', votes('Votes', withAnswers({ team0: 'yes', team1: 'no' })));

  await expect(page.locator('.pill .pill-main')).toContainText('2 changes');
  await expect(review.frame.locator('[data-fusen-changed]').first()).toHaveId('team0');
  await expect(review.frame.locator('[data-fusen-changed]').last()).toHaveId('team1');
});

test('rows in another order are not a change', async ({ site, page }) => {
  site.write('votes.html', votes('Votes', ANSWERS));
  const review = await site.open('votes.html');
  await expect(review.frame.locator('td').first()).toHaveText('team0');

  site.write('votes.html', votes('Votes, sorted', ANSWERS.toReversed()));

  await expect(page.locator('.pill .pill-main')).toContainText('1 change');
  await expectMarked(review.frame, 'H1');
  await expect(review.frame.locator('td').first()).toHaveText('team5');
});

const listed = (step) =>
  `<!doctype html><title>Plan</title><ul><li><p>First, ${step}.</p><p>Then ship.</p></li><li>Later</li></ul>`;

test('an edit inside a part marks the innermost part that changed', async ({ site }) => {
  site.write('plan.html', listed('test'));
  const review = await site.open('plan.html');
  await expect(review.frame.locator('p').first()).toHaveText('First, test.');

  site.write('plan.html', listed('test twice'));

  await expect(review.frame.locator('p').first()).toHaveText('First, test twice.');
  await expectMarked(review.frame, 'P');
});

const CELLS = 20_000;
const bigTable = (title, font) => `<!doctype html><title>Export</title><style>td{font-family:${font}}</style>
<h1>${title}</h1><script>document.title = 'Export, loaded';</script><table>${Array.from(
  { length: CELLS / 4 },
  (_, row) => `<tr><td>Team ${row}</td><td>${row % 3 === 0 ? 'yes' : 'no'}</td><td>${row % 10}</td><td>-</td></tr>`,
).join('')}</table>`;

test('a very big page shows what changed too, one part or every one', async ({ site, page }) => {
  site.write('export.html', bigTable('Export', 'serif'));
  const review = await site.open('export.html');
  await expect(review.frame.locator('tr').last()).toContainText('Team');
  const pill = page.locator('.pill .pill-main');

  site.write('export.html', bigTable('Export of May', 'serif'));
  await expect(pill).toContainText('1 change');
  await expectMarked(review.frame, 'H1');

  site.write('export.html', bigTable('Export of May', 'monospace'));
  await expect(pill).toContainText(`${CELLS} changes`);
});

const planWith = (...added) => `<!doctype html><title>Plan</title>
<style>body{font:16px/1.6 system-ui;margin:40px}.gap{height:900px}.added{height:300px}</style>
<h1>Plan</h1><a href="#end">To the end</a><div class="gap"></div>${added.map((text) => `<p class="added">${text}</p>`).join('')}
<p id="step">Move the readers over.</p><div class="gap"></div><p id="end">The end.</p><div class="gap"></div>`;
const ADDED = ['First, copy the rows.', 'Then count them.', 'Only then go on.'];

// Keeps what fusen tells the framed page. What it holds as the page reloads is what it was told by then, so a test edits
// the file only after that.
const listenInPage = (review) =>
  review.frame.locator('html').evaluate((html) => {
    const win = html.ownerDocument.defaultView;
    win.heard = [];
    win.addEventListener('message', ({ data }) => {
      win.heard.push(data);
    });
  });
const untilPageHeard = (review, isIt) =>
  expect
    .poll(async () => {
      const heard = await review.frame.locator('html').evaluate((html) => html.ownerDocument.defaultView.heard);
      return heard.some((message) => isIt(message));
    })
    .toBe(true);
const isOpening = ({ fusen, id }) => fusen === 'open' && Boolean(id);
const isDraft = ({ fusen, threads }) => fusen === 'threads' && threads.some(({ status }) => status === 'draft');

// The middle of a pin, which an open one growing doesn't move.
const heightOfPin = async (pin) => {
  const box = await pin.boundingBox();
  return box && box.y + box.height / 2;
};
const expectStillAt = (pin, before) =>
  expect
    .poll(async () => {
      const now = await heightOfPin(pin);
      return now === null ? null : Math.abs(now - before);
    }, 'the pin is where it was in the window')
    .toBeLessThanOrEqual(1);

async function planPage(site) {
  site.write('plan.html', planWith());
  const review = await site.open('plan.html');
  await review.post({ body: 'When?', anchor: { selector: '#step' } });
  await expect(review.pins).toHaveCount(1);
  await review.frame.locator('html').evaluate((html) => html.scrollTo(0, 650));
  await expect.poll(review.scrolledTo).toBe(650);
  return review;
}

async function editAbove(site, review) {
  site.write('plan.html', planWith(...ADDED));
  await expect(review.frame.getByText('Only then go on.')).toBeAttached();
}

test('an open comment stays where it was in the window when the page is edited above it', async ({ site }) => {
  const review = await planPage(site);
  await listenInPage(review);
  await review.pin(1).click();
  await expect(review.card).toBeVisible();
  await untilPageHeard(review, isOpening);
  const before = await heightOfPin(review.pin(1));

  await editAbove(site, review);

  await expectStillAt(review.pin(1), before);
  await expect(review.card).toBeInViewport({ ratio: 1 });
  expect(await review.scrolledTo(), 'the page scrolled by what came above').toBeGreaterThan(650 + 3 * 300);
});

test('a comment being written stays where it was in the window too', async ({ site, page }) => {
  const review = await planPage(site);
  await review.tool('Comment (C)').click();
  await expect(review.frame.locator('html')).toHaveAttribute('data-fusen-mode', 'comment');
  await listenInPage(review);
  await review.frame.locator('#step').click();
  await untilPageHeard(review, isDraft);
  const draft = page.locator('.pin.draft');
  const before = await heightOfPin(draft);

  await editAbove(site, review);

  await expectStillAt(draft, before);
});

test('Back still puts the scroll back after a reload that held a comment in place', async ({ site }) => {
  const review = await planPage(site);
  await listenInPage(review);
  await review.pin(1).click();
  await untilPageHeard(review, isOpening);
  const before = await heightOfPin(review.pin(1));
  await editAbove(site, review);
  await expectStillAt(review.pin(1), before);

  await review.frame.locator('html').evaluate((html) => html.scrollTo(0, 30));
  await expect.poll(review.scrolledTo).toBe(30);
  await review.frame.getByRole('link', { name: 'To the end' }).click();
  await expect.poll(review.scrolledTo).toBeGreaterThan(1000);
  // The same step the browser's Back takes. `page.goBack` waits for the whole tab to navigate, and only the frame does.
  await review.frame.locator('html').evaluate((html) => html.ownerDocument.defaultView.history.back());

  const off = async () => Math.abs((await review.scrolledTo()) - 30);
  await expect.poll(off, 'the scroll is where it was before the click').toBeLessThanOrEqual(1);
});

test('with no comment open, an edit keeps the scroll number', async ({ site }) => {
  const review = await planPage(site);
  await editAbove(site, review);
  await expect(review.pins).toHaveCount(1);
  await expect.poll(review.scrolledTo).toBe(650);
});

test('a scroll saved by the version before an update is still honoured', async ({ site }) => {
  const review = await planPage(site);
  const root = review.frame.locator('html');
  // What an older probe leaves behind as it loads the page again. Chrome's own restoring is switched off, which would
  // otherwise have the last word here, so that only fusen's is seen.
  await root.evaluate((html, key) => {
    html.ownerDocument.defaultView.history.scrollRestoration = 'manual';
    html.ownerDocument.defaultView.sessionStorage.setItem(key, '[0,650]');
    html.scrollTo(0, 0);
    html.ownerDocument.defaultView.location.reload();
  }, `fusen:scroll:${review.pageId}`);
  await expect.poll(review.scrolledTo).toBe(650);
});

test('a page that reloads itself, its file unchanged, keeps its pin', async ({ site, page }) => {
  const review = await planPage(site);
  const root = review.frame.locator('html');
  await root.evaluate((html) => {
    html.dataset.before = '';
    html.ownerDocument.defaultView.history.scrollRestoration = 'manual';
    html.ownerDocument.defaultView.location.reload();
  });
  await expect(root).not.toHaveAttribute('data-before');
  await expect.poll(() => root.evaluate((html) => html.ownerDocument.readyState)).toBe('complete');

  await root.evaluate((html) => html.scrollTo(0, 500));

  // The shell follows a scroll of the new document only after it has heard which pins that document has.
  await expect(page.locator('.scroller')).toHaveAttribute('style', /-500px/);
  await expect(review.pins).toHaveCount(1);
});
