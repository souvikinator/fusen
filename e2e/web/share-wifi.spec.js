// Sharing on the same wifi: the owner in the Share panel, and others who open the link.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import jsQR from 'jsqr';
import {
  expectHeldUntilPublished,
  expectHeldWithNoPlace,
  expectOnlyACommentToPublish,
  expectResolvedNeverPublished,
} from '../lib/held.js';
import { expectChangesForBoth, expectPublishedPhotosAlone, WHOLE } from '../lib/changed.js';
import { A_DRAWN_BAR, A_SECTION, expectOneOfTwoAlikeForBoth, expectRemovedPartPinnedForBoth } from '../lib/stood.js';
import { expectPinOnTabTheOwnerDidNotOpen, TWO_TABS } from '../lib/other-tab.js';
import { A_PAGE_WITH_A_BUTTON, expectOnlyOwnPresses } from '../lib/pressed.js';
import { BESIDE, expectMarked, reportPage } from '../lib/page-text.js';
import { middleOf, pinsOf } from '../lib/pins.js';
import { expect, PHONE, test } from '../lib/share-fixtures.js';
import { reviewPage } from '../lib/review-page.js';
import { collaborator, editRecord, givenTo, needsWifi, presence, redacted, sharePanel, visit } from '../lib/sharing.js';

async function openReport(site, sandbox, text = reportPage()) {
  site.write('report.html', text);
  const review = await site.open('report.html');
  await needsWifi(sandbox, review.pageId);
  return review;
}

async function shareOnWifi(page) {
  const share = sharePanel(page);
  await share.open();
  const link = await share.turnOn('Same wifi');
  await share.close();
  return link;
}

async function answeredAsk({ review, agent }, body, answer, options) {
  await review.leave(body, options);
  const thread = await review.thread(body);
  await agent.reply(thread.id, answer);
  await expect.poll(() => review.answers(body)).toEqual([answer]);
}

test('turning wifi on asks first, then gives a link, its QR code and how long it works', async ({
  site,
  sandbox,
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await openReport(site, sandbox);
  const share = sharePanel(page);
  await share.open();
  await expect(share.version).toHaveText('Not published yet');
  await expect(share.note).toHaveText('Turn on a place to share it');
  await expect(share.panel.getByRole('button', { name: 'Publish update' })).toBeHidden();
  await expect(share.panel.getByRole('button', { name: 'Download the HTML' })).toBeVisible();
  for (const name of ['Same wifi', 'Cloudflare', 'GitHub gist']) {
    await expect(share.place(name)).toBeVisible();
  }

  await share.place('Same wifi').click();

  await expect(share.confirm).toContainText('Shares version 1 here.');
  await expect(share.confirm.getByRole('combobox')).toBeVisible();
  await expect(share.link).toBeHidden();
  await share.confirm.getByRole('button', { name: 'Turn on' }).click();
  await expect(share.place('Same wifi')).toBeChecked();
  await expect(share.version).toHaveText('Version 1');
  await expect(share.tool).toHaveAccessibleName('Shared');
  const guestPort = sandbox.env.FUSEN_GUEST_PORT;
  await expect
    .poll(async () => redacted(await share.link.inputValue()))
    .toMatch(new RegExp(String.raw`^http://[\d.]+:${guestPort}/s/…/$`));

  const qrButton = share.panel.getByRole('button', { name: 'QR code' });
  const qr = share.panel.getByRole('img', { name: 'QR code' });
  await expect(qr).toBeHidden();
  await expect(qrButton).toHaveAttribute('aria-pressed', 'false');
  await qrButton.click();
  await expect(qrButton).toHaveAttribute('aria-pressed', 'true');
  // What a phone's camera would read from the picture.
  const side = 400;
  const pixels = await qr.evaluate(async (svg, size) => {
    const image = new globalThis.Image();
    image.src = `data:image/svg+xml,${encodeURIComponent(new XMLSerializer().serializeToString(svg))}`;
    await image.decode();
    const canvas = Object.assign(globalThis.document.createElement('canvas'), { width: size, height: size });
    const context2d = canvas.getContext('2d');
    context2d.drawImage(image, 0, 0, size, size);
    return [...context2d.getImageData(0, 0, size, size).data];
  }, side);
  const scanned = jsQR(Uint8ClampedArray.from(pixels), side, side)?.data;
  expect(scanned === (await share.link.inputValue()), 'the QR code reads as the link').toBe(true);
  await qrButton.click();
  await expect(qr).toBeHidden();

  await share.panel.getByRole('button', { name: 'Copy' }).click();
  await expect(share.panel.getByRole('button', { name: 'Copied' })).toBeVisible();

  const until = share.panel.locator('.meta span');
  await expect(until).toContainText('Works until');
  const before = await until.textContent();
  await share.panel.getByRole('combobox', { name: 'Change how long the link works' }).selectOption('30d');
  await expect(until).not.toHaveText(before);
  await expect(until).toContainText('Works until');
});

test('edits after sharing stay on the laptop until the owner publishes them', async ({ site, sandbox, page }) => {
  const review = await openReport(site, sandbox);
  await shareOnWifi(page);
  const share = sharePanel(page);

  site.write('report.html', reportPage({ end: 'The end. Rolled back at 15:40.' }));

  // With Share closed, a pill by the toolbar says it.
  await expect(share.pill).toBeVisible();
  await expect(share.tool).toHaveAccessibleName(/not published/);
  await share.open();
  await expect(share.note).toHaveText(/not published$/);
  await share.close();
  await share.pill.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(share.pill).toBeHidden();
  await expect(share.tool).toHaveAccessibleName('Shared');
  await share.open();
  await expect(share.version).toHaveText('Version 2');
  await expect(share.note).toHaveText('Up to date');

  const published = reportPage({ end: 'The end. Rolled back at 15:40.' });
  site.write('report.html', reportPage({ end: 'The end. Rolled back at 15:40.', style: 'h1{color:green}' }));
  await expect(share.note).toHaveText(/not published$/);
  await expectMarked(review.frame, 'H1');
  site.write('report.html', published);
  await expect(share.note).toHaveText('Up to date');
});

test('Publish stays the same button when the text beside it becomes one', async ({ site, sandbox, page }) => {
  await openReport(site, sandbox);
  await shareOnWifi(page);
  const { pill } = sharePanel(page);
  const publish = pill.getByRole('button', { name: 'Publish', exact: true });
  const jump = pill.getByRole('button', { name: /not published/ });

  site.write('report.html', reportPage().replace('<p id="end">The end.</p>', ''));
  await expect(publish).toBeVisible();
  await expect(jump).toHaveCount(0);
  await publish.focus();
  site.write('report.html', reportPage({ version: 'v2' }));

  await expect(jump).toBeVisible();
  await expect(publish).toBeFocused();
});

test('turning wifi off takes the link away, and on again shares the published version', async ({
  site,
  sandbox,
  page,
}) => {
  await openReport(site, sandbox);
  const share = sharePanel(page);
  await share.open();
  await share.turnOn('Same wifi');

  await share.place('Same wifi').click();
  await expect(share.confirm).toContainText('People on your network lose the page.');
  await share.confirm.getByRole('button', { name: 'Turn off' }).click();
  await expect(share.place('Same wifi')).not.toBeChecked();
  await expect(share.link).toBeHidden();
  await expect(share.note).toHaveText('Not shared anywhere');

  site.write('report.html', reportPage({ end: 'The end. Not out yet.' }));
  await share.place('Same wifi').click();
  await expect(share.confirm).toContainText('Shares version 1 here.');
  await share.confirm.getByRole('button', { name: 'Turn on' }).click();
  await expect(share.link).toHaveValue(/\/s\//);
  await expect(share.version).toHaveText('Version 1');
  await expect(share.note).toHaveText(/not published$/);
});

test('turning wifi on or off shows in the owner’s other tab by itself', async ({ site, sandbox, page, context }) => {
  const review = await openReport(site, sandbox);
  const secondTab = await context.newPage();
  await reviewPage({ page: secondTab, sandbox, pageId: review.pageId }).open();
  const other = sharePanel(secondTab);
  await expect(other.tool).toHaveAccessibleName('Share');

  await shareOnWifi(page);
  await expect(other.tool).toHaveAccessibleName('Shared');

  const share = sharePanel(page);
  await share.open();
  await share.turnOff('Same wifi');
  await expect(other.tool).toHaveAccessibleName('Share');
});

test('a page with a secret needs a tick before it goes out, as a link or a file', async ({ site, sandbox, page }) => {
  const leaky = `<link rel="stylesheet" href="missing.css"><p id="first">token sk-${'a1B2'.repeat(10)}</p>`;
  await openReport(site, sandbox, leaky);
  const share = sharePanel(page);
  await share.open();

  await share.panel.getByRole('button', { name: 'Download the HTML' }).click();

  const download = share.confirm.getByRole('button', { name: 'Download' });
  await expect(share.confirm).toContainText('contains secrets');
  await expect(download).toBeDisabled();
  await share.confirm.getByRole('checkbox').check();
  const saved = page.waitForEvent('download');
  await download.click();
  const file = await saved;
  expect(file.suggestedFilename()).toBe('report.html');

  await share.place('Same wifi').click();

  const turnOn = share.confirm.getByRole('button', { name: 'Turn on' });
  await expect(share.confirm).toContainText('contains secrets');
  await expect(turnOn).toBeDisabled();
  await share.confirm.getByRole('checkbox').check();
  await turnOn.click();
  await expect(page.locator('.toast')).toContainText('Same wifi is on with version 1 · 1 reference left out');
});

// What the page needs from the folder around it: a style sheet, a picture and a page in a frame.
const NEARBY =
  '<link rel="stylesheet" href="style.css"><img alt="chart" src="chart.svg"><iframe id="inner" src="inner.html"></iframe>';

const localReferences = (copy) =>
  copy
    .locator('[src], link[href]')
    .evaluateAll((found) =>
      found
        .map((element) => element.getAttribute('src') ?? element.getAttribute('href'))
        .filter((address) => !/^(data:|about:|https?:|#)/.test(address)),
    );

test('a page that changes with Turn on open goes out as it now is, complete in the link and the file', async ({
  site,
  sandbox,
  page,
  join,
}) => {
  site.write('style.css', 'h1{color:rgb(200, 0, 0)}');
  site.write(
    'chart.svg',
    '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20"/></svg>',
  );
  site.write('inner.html', '<p>Only in the frame</p>');
  const review = await openReport(site, sandbox, reportPage({ extra: NEARBY }));
  const share = sharePanel(page);
  await share.open();
  await share.place('Same wifi').click();
  await expect(share.confirm).toContainText('Shares version 1 here.');

  const lookedAgain = page.waitForResponse((response) => response.url().endsWith('/publish/preview'));
  site.write('report.html', reportPage({ version: 'v2', extra: NEARBY }));
  await lookedAgain;
  await expect(review.frame.locator('h1')).toHaveText('Latency RCA v2');
  await share.confirm.getByRole('button', { name: 'Turn on' }).click();

  await expect(share.place('Same wifi')).toBeChecked();
  await expect(page.getByText('The page changed since you looked.')).toHaveCount(0);
  const link = await share.link.inputValue();
  const saved = page.waitForEvent('download');
  await share.panel.getByRole('button', { name: 'Download the HTML' }).click();
  const download = await saved;
  const copy = path.join(sandbox.folder('elsewhere'), 'copy.html');
  await download.saveAs(copy);

  const guest = collaborator(await join());
  await visit(guest.page, link);
  const file = await join();
  await file.goto(pathToFileURL(copy).href);
  for (const shown of [guest.content, file]) {
    await expect(shown.locator('h1')).toHaveText('Latency RCA v2');
    await expect(shown.locator('h1')).toHaveCSS('color', 'rgb(200, 0, 0)');
    await expect(shown.locator('img')).toHaveJSProperty('naturalWidth', 40);
    // Blank: not the page that was there, and no error page either.
    await expect(shown.frameLocator('#inner').locator('body')).toHaveText('');
  }
  expect(await localReferences(file)).toEqual([]);
});

const square = (side) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${side}" height="${side}"><rect width="${side}" height="${side}"/></svg>`;

// Pictures that offer the browser a choice, by how sharp the screen is and by its colours, and a sound.
const MEDIA = `<img id="sharp" alt="" src="plain.svg" srcset="plain.svg 1x, sharp.svg 2x">
<img id="gap" alt="" src="plain.svg" srcset="missing.svg 2x">
<picture><source media="(prefers-color-scheme: dark)" srcset="night.svg"><img id="night" alt="" src="plain.svg"></picture>
<audio id="beep" src="beep.m4a" controls></audio>`;

test('people who open the link get the pictures made for their screen, and sound that plays', async ({
  site,
  sandbox,
  page,
  join,
}) => {
  // How wide each picture is says which file it is; a sharp one counts half on a sharp screen.
  site.write('plain.svg', square(10));
  site.write('sharp.svg', square(60));
  site.write('night.svg', square(50));
  site.write('beep.m4a', fs.readFileSync(new URL('files/beep.m4a', import.meta.url)));
  await openReport(site, sandbox, reportPage({ extra: MEDIA }));
  const link = await shareOnWifi(page);

  const guest = collaborator(await join({ deviceScaleFactor: 2, colorScheme: 'dark' }));
  await visit(guest.page, link);

  const { content } = guest;
  await expect(content.locator('#sharp')).toHaveJSProperty('naturalWidth', 30);
  await expect(content.locator('#gap')).toHaveJSProperty('naturalWidth', 10);
  await expect(content.locator('#night')).toHaveJSProperty('naturalWidth', 50);
  const beep = content.locator('#beep');
  await expect.poll(() => beep.evaluate((audio) => audio.error?.message ?? audio.duration)).toBeCloseTo(0.3, 1);
});

test('a wifi link made on another network is paused until it is shared on this one', async ({
  site,
  sandbox,
  page,
  join,
}) => {
  const review = await openReport(site, sandbox);
  await shareOnWifi(page);
  await sandbox.fusen(['stop']);
  editRecord(sandbox, review.pageId, (record) => {
    record.shares[0].network = '203.0.113.0/24';
  });
  await sandbox.serve();
  await review.open();
  const share = sharePanel(page);

  await expect(share.tool).toHaveAccessibleName('Share · Same wifi is paused');
  await expect(share.tool.locator('.stuck')).toBeVisible();
  await share.open();
  await expect(share.panel).toContainText('Paused: made on another network');
  await expect(share.panel).toContainText('It works again when you’re back on that network.');
  await expect(share.link).toBeHidden();
  await share.panel.getByRole('button', { name: 'Share on this network' }).click();
  await expect(share.confirm).toContainText('Makes a link for this network, with version 1.');
  await share.confirm.getByRole('button', { name: 'Turn on' }).click();

  await expect(share.link).toHaveValue(/\/s\//);
  await expect(share.tool).toHaveAccessibleName('Shared');
  await expect(share.tool.locator('.stuck')).toHaveCount(0);
  const guest = collaborator(await join());
  await visit(guest.page, await share.link.inputValue());
  await expect(guest.content.locator('h1')).toHaveText('Latency RCA v1');
});

test('two guests and two owner tabs see each other’s comments, replies and resolves live', async ({
  site,
  sandbox,
  page,
  context,
  join,
}) => {
  const review = await openReport(site, sandbox);
  const link = await shareOnWifi(page);
  const secondTab = await context.newPage();
  const tab = reviewPage({ page: secondTab, sandbox, pageId: review.pageId });
  await tab.open();
  const ana = collaborator(await join());
  const bo = collaborator(await join());
  await visit(ana.page, link);
  await visit(bo.page, link);
  const everyone = [review.pins, tab.pins, ana.pins, bo.pins];
  const counts = async (number) => {
    for (const pins of everyone) {
      await expect(pins).toHaveCount(number);
    }
  };

  await ana.comment('Ana asks', { on: '#first', name: 'Ana' });
  await counts(1);
  await bo.comment('Bo asks', { on: '#second', name: 'Bo' });
  await counts(2);
  await tab.showThread(1);
  await bo.openThread(1);
  await bo.reply('Bo answers Ana');

  await expect(tab.card.locator('.msg .body')).toHaveText(['Ana asks', 'Bo answers Ana']);
  await ana.openThread(1);
  await expect(ana.bodies).toHaveText(['Ana asks', 'Bo answers Ana']);
  await review.showThread(1);
  await expect(review.card.locator('.msg .body')).toHaveText(['Ana asks', 'Bo answers Ana']);

  await review.card.getByRole('button', { name: 'Resolve' }).click();
  // An open card keeps its pin, so the others see it change there and lose the pin once they close it.
  await expect(tab.card.getByRole('button', { name: 'Reopen' })).toBeVisible();
  for (const viewer of [secondTab, ana.page, bo.page]) {
    await viewer.keyboard.press('Escape');
  }
  await counts(1);
});

test('a guest sees the page and the public comments, never what is private', async ({
  site,
  sandbox,
  page,
  agent,
  join,
}) => {
  const review = await openReport(site, sandbox);
  await answeredAsk({ review, agent }, 'Is Monday too soon?', 'Tuesday is safer.', { on: '#first' });
  await review.followUp(1, 'Draft a rollback note for me', 'Ask agent privately');
  // An agent is told to reply to the follow-up's own id, which keeps the answer as private as the question.
  await expect.poll(() => review.answers('Is Monday too soon?')).toHaveLength(2);
  const { replies } = await review.thread('Is Monday too soon?');
  await agent.reply(replies.at(-1).id, 'Here is the secret draft.');
  await expect.poll(() => review.answers('Is Monday too soon?')).toHaveLength(3);
  await answeredAsk({ review, agent }, 'Is the alert noisy?', 'Very noisy, privately.', {
    on: '#second',
    mode: 'Ask agent privately',
  });
  const link = await shareOnWifi(page);
  const secrets = /rollback note|secret draft|alert noisy|noisy, privately/;

  const guest = collaborator(await join());
  await visit(guest.page, link);

  await expect(guest.pins).toHaveCount(1);
  await guest.openThread(1);
  await expect(guest.bodies).toHaveText(['Is Monday too soon?', 'Tuesday is safer.']);
  await expect(guest.card).not.toContainText(secrets);
  await guest.close();
  // Also nothing hidden in what the guest's browser is given.
  expect(await givenTo(guest.page)).toContain('Tuesday is safer.');
  expect(await givenTo(guest.page)).not.toMatch(secrets);

  // Nor when something private is written while the guest is on the page.
  await review.leave('Another secret draft', { on: '#end', mode: 'Ask agent privately' });
  await review.leave('Public afterwards', { on: '#end', mode: 'Comment' });
  await expect(guest.pins).toHaveCount(2);
  expect(await givenTo(guest.page)).not.toMatch(secrets);
});

test('a guest gets a boxed-in copy of the page, with fewer tools than the owner', async ({
  site,
  sandbox,
  page,
  join,
}) => {
  fs.writeFileSync(path.join(sandbox.project, '.env'), 'API_KEY=not-a-real-key');
  const port = sandbox.env.FUSEN_PORT;
  const hostile = `<output id="hostile"></output><script>
  (async () => {
    const out = [];
    for (const [name, url] of [['overview', 'http://127.0.0.1:${port}/api/overview'],
      ['pending', 'http://127.0.0.1:${port}/api/pending?cwd=/'], ['envFile', '.env']]) {
      try { out.push(name + ': ' + (await fetch(url)).status); } catch { out.push(name + ': blocked'); }
    }
    try { out.push('shell: ' + parent.document.title); } catch { out.push('shell: blocked'); }
    document.getElementById('hostile').textContent = out.join(', ');
  })();
</script>`;
  await openReport(site, sandbox, reportPage({ extra: hostile }));
  const link = await shareOnWifi(page);

  const guest = collaborator(await join());
  await visit(guest.page, link);

  await expect(guest.page.locator('iframe')).not.toHaveAttribute('sandbox', /allow-same-origin/);
  const out = guest.content.locator('#hostile');
  await expect(out).toContainText('shell: blocked');
  await expect(out).not.toContainText(': 200');
  for (const name of ['Comment (C)', 'Comments', 'More']) {
    await expect(guest.page.getByRole('button', { name, exact: true })).toBeVisible();
  }
  await expect(guest.page.getByRole('button', { name: /^(Pages|Share)/ })).toHaveCount(0);
  await expect(guest.page.getByRole('status', { name: /^(Agent|fusen)/ })).toHaveCount(0);
  await guest.page.keyboard.press('p');
  await guest.page.keyboard.press('c');
  // C answered, so P had its turn and did nothing.
  await expect(guest.page.getByRole('button', { name: 'Comment (C)' })).toHaveAttribute('aria-pressed', 'true');
  await expect(guest.page.locator('.pal')).toHaveCount(0);
});

const toWebsite = (page) => page.locator('.toolbar').getByRole('link');

test("a collaborator's bar links to the website, and the website isn't told which report they came from", async ({
  site,
  sandbox,
  page,
  join,
}) => {
  await openReport(site, sandbox);
  const address = await page.locator('script[data-fusen-page]').getAttribute('data-fusen-site');
  test.skip(!address, 'this build of fusen has no website address (build it with FUSEN_SITE_URL)');
  const link = await shareOnWifi(page);
  const guest = collaborator(await join());
  await visit(guest.page, link);

  await expect(toWebsite(guest.page)).toHaveText('fusen');
  await expect(toWebsite(guest.page)).toHaveAccessibleName('fusen, website (opens in a new tab)');
  await expect(toWebsite(page)).toHaveCount(0);
  await guest.page.getByRole('button', { name: 'More' }).click();
  await expect(guest.page.getByRole('menuitem')).toHaveText(['Set your name', 'Dark page', 'Hide toolbar']);
  await guest.page.keyboard.press('Escape');

  const context = guest.page.context();
  await context.route(`${address}**`, (route) => route.fulfill({ contentType: 'text/html', body: 'The website' }));
  const [website, request] = await Promise.all([
    context.waitForEvent('page'),
    context.waitForEvent('request', (sent) => sent.url() === address),
    toWebsite(guest.page).click(),
  ]);
  await expect(website.locator('body')).toHaveText('The website');
  const headers = await request.allHeaders();
  expect(headers.referer).toBeUndefined();
  await expect(guest.page.locator('.toolbar')).toBeVisible();
});

async function rightEdge(part) {
  const box = await part.boundingBox();
  return box.x + box.width;
}

test("on a small phone, a full bar stays on the screen and keeps its buttons' size", async ({
  site,
  sandbox,
  page,
  join,
}) => {
  await openReport(site, sandbox);
  const link = await shareOnWifi(page);
  const phone = await join(PHONE);
  await visit(phone, link);
  const more = phone.getByRole('button', { name: 'More' });
  const roomy = await more.boundingBox();
  for (const name of ['Ana', 'Ben', 'Cy']) {
    const other = collaborator(await join());
    await visit(other.page, link);
    await other.comment(`From ${name}`, { name });
  }
  const { faces } = presence(phone);
  await expect(faces).toHaveText('OA+2');

  await phone.setViewportSize({ width: 320, height: 640 });

  await expect.poll(() => rightEdge(phone.locator('.toolbar'))).toBeLessThan(320);
  expect(await rightEdge(faces)).toBeLessThan(await rightEdge(phone.locator('.toolbar')));
  const crowded = await more.boundingBox();
  expect(crowded.width).toBe(roomy.width);
});

test('a guest comments under their name, and both sides see who is here', async ({ site, sandbox, page, join }) => {
  const review = await openReport(site, sandbox);
  const link = await shareOnWifi(page);
  const owner = presence(page);
  await expect(owner.faces).toBeHidden();

  const guest = collaborator(await join());
  await visit(guest.page, link);

  const others = presence(guest.page);
  await expect(others.faces).toHaveAccessibleName('2 here: you, Owner');
  await expect(others.faces).toHaveText('O');
  await others.expectPeople(['You', 'Owner'], ['Here now', 'On their computer']);
  await expect(owner.faces).toHaveAccessibleName('2 here: you, Guest');
  await expect(page.locator('.toast')).toContainText('Guest opened the page');

  await guest.compose('#first');
  await expect(guest.card.getByRole('textbox', { name: 'Your name' })).toBeFocused();
  await expect(guest.card.getByRole('button', { name: 'Who sees it' })).toHaveCount(0);
  await expect(guest.card.locator('.hint')).toHaveText('Everyone on the link sees it.');
  await guest.post('From a guest', 'Ana');

  await expect
    .poll(async () => {
      const thread = await review.thread('From a guest');
      return thread && [thread.author, thread.guestName, thread.status];
    })
    .toEqual(['guest', 'Ana', 'posted']);
  await guest.openThread(1);
  await expect(guest.card.getByRole('button', { name: 'Delete message' })).toHaveCount(1);
  await expect(guest.card.getByRole('button', { name: 'Resolve' })).toHaveCount(0);
  await guest.close();

  await expect(owner.faces).toHaveAccessibleName('2 here: you, Ana');
  await owner.expectPeople(['You', 'Ana'], ['Here now', 'On the wifi link']);
  await expect(page.locator('.toast').filter({ hasText: 'opened the page' })).toHaveCount(0);
  await guest.page.getByRole('button', { name: 'More' }).click();
  await expect(guest.page.getByRole('menuitem', { name: 'Name: Ana' })).toBeVisible();
  await guest.page.keyboard.press('Escape');

  await guest.page.close();
  await expect(owner.faces).toBeHidden();
});

test('a guest who replies for the first time is asked for a name too', async ({ site, sandbox, page, join }) => {
  const review = await openReport(site, sandbox);
  await review.leave('Is this right?', { mode: 'Comment' });
  const link = await shareOnWifi(page);
  const guest = collaborator(await join());
  await visit(guest.page, link);

  await guest.openThread(1);

  const name = guest.card.getByRole('textbox', { name: 'Your name' });
  await expect(name).toBeVisible();
  const box = await guest.card.getByRole('textbox', { name: 'Reply' }).boundingBox();
  const above = await name.boundingBox();
  expect(above.y).toBeLessThan(box.y);
});

test('a new guest on a phone is asked for a name on the sheet', async ({ site, sandbox, page, join }) => {
  await openReport(site, sandbox);
  const link = await shareOnWifi(page);
  const phone = await join(PHONE);
  await visit(phone, link);

  await phone.getByRole('button', { name: 'Comment (C)' }).tap();
  await phone.frameLocator('iframe').locator('#title').tap();

  await expect(phone.locator('.sheet').getByRole('textbox', { name: 'Your name' })).toBeVisible();
});

test('a guest with one tab too many is told to close one', async ({ site, sandbox, page, join }) => {
  await openReport(site, sandbox);
  const link = await shareOnWifi(page);
  const settings = path.join(sandbox.env.FUSEN_HOME, 'settings.json');
  fs.writeFileSync(settings, JSON.stringify({ limits: { tabsPerGuest: 1 } }));
  const first = await join();
  await visit(first, link);
  await expect(presence(page).faces).toHaveAccessibleName('2 here: you, Guest');

  const second = await first.context().newPage();
  await visit(second, link);

  await expect(second.locator('.toast')).toContainText('Too many tabs open on this page. Close one and try again.');
});

test('a guest gets what the owner publishes, with the changed heading marked', async ({
  site,
  sandbox,
  page,
  join,
}) => {
  await openReport(site, sandbox);
  const link = await shareOnWifi(page);
  const guest = collaborator(await join());
  await visit(guest.page, link);
  const heading = guest.content.locator('h1');
  await expect(heading).toHaveText('Latency RCA v1');

  site.write('report.html', reportPage({ style: 'h1{color:green}' }));
  const { pill } = sharePanel(page);
  await expect(pill).toBeVisible();
  // Not even a reload gets the guest what isn't published.
  await guest.page.reload();
  await expect(heading).toHaveCSS('color', 'rgb(0, 0, 0)');
  await pill.getByRole('button', { name: 'Publish', exact: true }).click();

  await expect(heading).toHaveCSS('color', 'rgb(0, 128, 0)');
  await expectMarked(guest.content, 'H1');
});

test('a guest of a page that changes by itself sees only the edit marked', async ({ site, sandbox, page, join }) => {
  const counting = `<p id="count">Counting</p><script>
  let count = 0;
  setInterval(() => { document.querySelector('#count').textContent = 'Counted to ' + (count += 1); }, 300);
</script>`;
  const review = await openReport(site, sandbox, reportPage({ extra: counting }));
  const link = await shareOnWifi(page);
  const guest = collaborator(await join());
  await visit(guest.page, link);
  const count = guest.content.locator('#count');
  await expect(count).toHaveText(/^Counted to/);
  // The guest's next look at the page comes late, when it has counted on.
  await guest.page.route('**/_fusen/probe.js', async (route) => {
    await expect(count).toHaveText(/^Counted to/);
    await route.continue();
  });

  site.write('report.html', reportPage({ version: 'v2', extra: counting }));
  await expect(review.frame.locator('h1')).toHaveText('Latency RCA v2');
  const { pill } = sharePanel(page);
  await expect(pill).toContainText('1 change');
  await pill.getByRole('button', { name: 'Publish', exact: true }).click();

  await expect(guest.content.locator('h1')).toHaveText('Latency RCA v2');
  await expectMarked(guest.content, 'H1');
});

// Someone on the link, with what tells where their pins are on the page.
async function invite(join, link, watch) {
  const guest = collaborator(await join());
  watch?.(guest.page);
  await visit(guest.page, link);
  const pin = (number) => guest.page.getByRole('button', { name: `Comment ${number}`, exact: true });
  return { ...guest, ...pinsOf({ page: guest.page, frame: guest.content, pin }) };
}

async function openOnWifi({ site, sandbox, page, join }) {
  const review = await openReport(site, sandbox);
  const link = await shareOnWifi(page);
  return { review, invite: (watch) => invite(join, link, watch) };
}

test('a comment on a tab the owner did not open before publishing keeps its pin', async ({
  site,
  sandbox,
  page,
  join,
}) => {
  const review = await openReport(site, sandbox, TWO_TABS);
  const link = await shareOnWifi(page);
  await expectPinOnTabTheOwnerDidNotOpen({ site, page, review, invite: () => invite(join, link) });
});

test('a thread started on an unpublished version is told to no guest until it is published', async ({
  site,
  sandbox,
  page,
  agent,
  join,
}) => {
  const { review, invite: someone } = await openOnWifi({ site, sandbox, page, join });
  await expectHeldUntilPublished({ site, page, agent, review, invite: someone });
});

for (const [name, expectation] of [
  ['with no place is held too', expectHeldWithNoPlace],
  ['that is resolved before a publish is never published', expectResolvedNeverPublished],
  ['can be published when the page is back as it was', expectOnlyACommentToPublish],
]) {
  test(`a thread started on an unpublished version ${name}`, async ({ site, sandbox, page, join }) => {
    const { review, invite: someone } = await openOnWifi({ site, sandbox, page, join });
    await expectation({ site, page, review, invite: someone });
  });
}

test('a comment written while the owner publishes is refused with its words kept, and posts on the new copy', async ({
  site,
  sandbox,
  page,
  join,
}) => {
  const review = await openReport(site, sandbox);
  const guest = await invite(join, await shareOnWifi(page));
  const body = guest.card.getByRole('textbox', { name: 'Comment' });
  const post = guest.card.getByRole('button', { name: 'Comment', exact: true });
  await guest.compose('#first');
  await guest.card.getByRole('textbox', { name: 'Your name' }).fill('Ana');
  await body.fill('Is this still right?');

  site.write('report.html', reportPage({ version: 'v2' }));
  const { pill } = sharePanel(page);
  await pill.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(guest.content.locator('h1')).toHaveText('Latency RCA v2');
  await post.click();

  const told = guest.page.getByText('The page was updated; click the part again to comment on it', { exact: true });
  await expect(told).toBeVisible();
  await expect(body).toHaveValue('Is this still right?');
  await guest.content.locator('#first').click();
  await expect(body).toHaveValue('Is this still right?');
  await post.click();
  await expect(guest.pins).toHaveCount(1);
  await expect(review.pins).toHaveCount(1);
});

test('opening a collaborator’s comment presses nothing on the owner’s page', async ({ site, sandbox, page, join }) => {
  const review = await openReport(site, sandbox, A_PAGE_WITH_A_BUTTON);
  const guest = await invite(join, await shareOnWifi(page));
  await expectOnlyOwnPresses({ review, pins: pinsOf(review), guest });
});

test('a part that gets a copy beside it is marked unsure for the guest too', async ({ site, sandbox, page, join }) => {
  const review = await openReport(site, sandbox, A_SECTION.whole);
  const guest = await invite(join, await shareOnWifi(page));
  await expectOneOfTwoAlikeForBoth({ site, page, review, guest });
});

for (const [name, thing] of [
  ['a section', A_SECTION],
  ['a bar that a script draws', A_DRAWN_BAR],
]) {
  test(`${name} that is removed is pinned where it stood for the guest too`, async ({ site, sandbox, page, join }) => {
    const review = await openReport(site, sandbox, thing.whole);
    const guest = await invite(join, await shareOnWifi(page));
    await expectRemovedPartPinnedForBoth({ site, sandbox, page, review, guest, thing });
  });
}

test('a part the owner rewords and removes by hand has its photos, for the guest once published', async ({
  site,
  sandbox,
  page,
  join,
}) => {
  const review = await openReport(site, sandbox, WHOLE);
  const guest = await invite(join, await shareOnWifi(page));
  await expectChangesForBoth({ site, page, review, guest });
});

test('a guest gets no photo of what was never published', async ({ site, sandbox, page, join }) => {
  const review = await openReport(site, sandbox, WHOLE);
  const guest = await invite(join, await shareOnWifi(page));
  await expectPublishedPhotosAlone({ site, page, review, guest });
});

const withPicture = (end) => `<!doctype html><title>Report</title><style>body{margin:40px}</style>
<h1>Report</h1><img id="chart" alt="Latency" src="chart.svg"><p id="end">${end}</p>`;

// A shared copy has the picture's file in it, and the owner's page its address.
test('an edit elsewhere is no change of a picture, commented on by the owner or by a guest', async ({
  site,
  sandbox,
  page,
  join,
}) => {
  site.write('chart.svg', square(80));
  const review = await openReport(site, sandbox, withPicture('The end.'));
  await review.leave('Which weeks?', { on: '#chart', mode: 'Comment' });
  const guest = await invite(join, await shareOnWifi(page));
  await expect(guest.pins).toHaveCount(1);
  await expect(guest.pins).not.toHaveClass(/changed/);
  await guest.comment('Which region?', { on: '#chart', name: 'Ana' });
  await review.leave('And then?', { on: '#end', mode: 'Comment' });
  const bodies = ['Which weeks?', 'Which region?', 'And then?'];
  const threads = () => Promise.all(bodies.map((body) => review.thread(body)));
  await expect
    .poll(async () => {
      const all = await threads();
      return all.map((thread) => Boolean(thread?.photo));
    }, 'the first photos')
    .toEqual([true, true, true]);

  site.write('report.html', withPicture('The end, for now.'));

  await expect
    .poll(async () => {
      const all = await threads();
      return all.map(({ changes }) => changes?.length ?? 0);
    })
    .toEqual([0, 0, 1]);
});

test("a guest's comment is pinned by its place for everyone", async ({ site, sandbox, page, join }) => {
  const review = await openReport(site, sandbox);
  const link = await shareOnWifi(page);
  const ana = await invite(join, link);
  const word = () => ana.wordBox('#first', 'spiked');
  const { x, y } = middleOf(await word());

  await ana.page.mouse.dblclick(x, y);
  await ana.page.getByRole('button', { name: 'Comment', exact: true }).click();
  await ana.post('Which spike?', 'Ana');

  const { id } = await review.thread('Which spike?');
  const record = await sandbox.api(`/api/pages/${review.pageId}`);
  expect(record.places[id]?.file, 'the owner has its place').toBeTruthy();
  const given = JSON.parse(await givenTo(ana.page));
  expect(given.places[id], 'and so does the link').toEqual(record.places[id]);
  const bo = await invite(join, link);
  await expect(bo.pins).toHaveCount(1);
  // A pin of selected words stands just past them.
  await bo.expectPinIn(1, () => bo.wordBox('#first', 'spiked'), 16);
});

const isLoaded = (image) => image.complete && image.naturalWidth > 0;

// The guest's photo is from a narrower window than the owner's, which shows other words around the thing.
test("an answer without an edit is no change to a guest's photo from another window", async ({
  site,
  sandbox,
  page,
  agent,
  join,
}) => {
  const review = await openReport(site, sandbox, reportPage({ extra: BESIDE }));
  const ana = await invite(join, await shareOnWifi(page));
  await ana.page.setViewportSize({ width: 700, height: 900 });
  await ana.comment('Why a second lookup?', { on: '#cause', name: 'Ana' });
  const hasPhoto = async (body) => {
    const found = await review.thread(body);
    return Boolean(found?.photo);
  };
  await expect.poll(() => hasPhoto('Why a second lookup?'), 'a photo').toBe(true);
  const { id } = await review.thread('Why a second lookup?');

  await agent.reply(id, 'It was one per line item.');
  await review.leave('One more', { on: 'h1', mode: 'Comment' });
  await expect.poll(() => hasPhoto('One more'), 'the photos asked for before are taken').toBe(true);

  const answered = await review.thread('Why a second lookup?');
  expect(answered.changes).toBeUndefined();
  await review.showThread(1);
  await expect(review.card.locator('.shot')).toContainText('Photo from when the comment was made');
  await expect(review.card.locator('.tag')).toHaveCount(0);
});

test("a guest's thread gets its photo, and everyone sees it", async ({ site, sandbox, page, agent, join }) => {
  const review = await openReport(site, sandbox);
  const ana = await invite(join, await shareOnWifi(page));

  await ana.comment('Is this the p99?', { on: '#first', name: 'Ana' });

  const thread = () => review.thread('Is this the p99?');
  await expect
    .poll(async () => {
      const found = await thread();
      return Boolean(found?.photo);
    }, 'a photo')
    .toBe(true);
  const { id } = await thread();
  await review.showThread(1);
  await review.card.getByRole('button', { name: 'Show or hide the photo' }).click();
  await expect.poll(() => review.card.locator('.views img').evaluate(isLoaded), 'the owner sees it').toBe(true);

  site.write('report.html', reportPage().replace('p99 latency spiked', 'p95 latency doubled'));
  await agent.reply(id, 'It was the p95, fixed.');
  await expect
    .poll(async () => {
      const found = await thread();
      return found.changes?.some((change) => change.answer === found.replies.at(-1)?.id) ?? false;
    }, 'the change of the answer')
    .toBe(true);

  await ana.openThread(1);
  await expect(ana.card).toContainText('It was the p95, fixed.');
  await ana.card.getByRole('button', { name: 'Show or hide the photo' }).click();
  const shots = ana.card.locator('.views img');
  await expect(shots).toHaveCount(1);
  await expect(ana.card.getByRole('button', { name: 'After' })).toBeHidden();

  await sharePanel(page).pill.getByRole('button', { name: 'Publish', exact: true }).click();

  await expect(ana.card.getByRole('button', { name: 'Before' })).toBeVisible();
  await expect(ana.card.getByRole('button', { name: 'After' })).toBeVisible();
  await expect(shots).toHaveCount(2);
  const both = await shots.all();
  for (const shot of both) {
    await expect.poll(() => shot.evaluate(isLoaded), 'the guest sees it').toBe(true);
  }
});
