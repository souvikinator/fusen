// Sharing through Cloudflare, with fusen's Worker running on this machine.
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '../lib/local-worker.js';
import {
  expectHeldUntilPublished,
  expectHeldWithNoPlace,
  expectOnlyACommentToPublish,
  expectResolvedNeverPublished,
} from '../lib/held.js';
import { expectChangesForBoth, expectPublishedPhotosAlone, WHOLE } from '../lib/changed.js';
import { A_SECTION, expectOneOfTwoAlikeForBoth, expectRemovedPartPinnedForBoth } from '../lib/stood.js';
import { expectPinOnTabTheOwnerDidNotOpen, TWO_TABS } from '../lib/other-tab.js';
import { expectMarked, reportPage } from '../lib/page-text.js';
import { middleOf, pinsOf } from '../lib/pins.js';
import { PHONE } from '../lib/share-fixtures.js';
import {
  askAgainAsGuest,
  collaborator,
  editRecord,
  expectLearnMore,
  givenTo,
  needsWifi,
  presence,
  redacted,
  sharePanel,
  sourcesAskedBy,
  visit,
} from '../lib/sharing.js';

// The Worker takes a while to start the first time, and each test then waits for it and fusen to sync.
test.describe.configure({ mode: 'default' });

const PRIVATE = 'Draft a rollback note for me';
const LOST_WORKER = "fusen lost access to your Worker, so updates and comments don't get through.";
const DRAFT = 'Here is the draft.';

async function shareOnCloudflare(page) {
  const share = sharePanel(page);
  await share.open();
  const link = await share.turnOn('Cloudflare');
  await share.close();
  return link;
}

// A page with one public comment and, in the same thread, a private ask and its answer. Then it goes out on Cloudflare.
async function published({ site, page, agent }) {
  site.write('report.html', reportPage());
  const review = await site.open('report.html', { title: 'Rollout plan' });
  await review.leave('Is Monday too soon?', { mode: 'Comment' });
  const turn = await review.listenTo(agent);
  await review.followUp(1, PRIVATE, 'Ask agent privately');
  expect(await turn.handedOver).toContain(PRIVATE);
  await expect.poll(() => review.answers('Is Monday too soon?')).toEqual([PRIVATE]);
  const { replies } = await review.thread('Is Monday too soon?');
  await agent.reply(replies[0].id, DRAFT);
  await expect.poll(() => review.answers('Is Monday too soon?')).toEqual([PRIVATE, DRAFT]);
  await agent.endTurn();
  await page.keyboard.press('Escape');
  const link = await shareOnCloudflare(page);
  return { review, link };
}

async function arrive(join, link) {
  const page = await join();
  await visit(page, link);
  return collaborator(page);
}

// The phone link is only shown as a QR code, so it is read from fusen's record.
async function phoneLink(sandbox, review) {
  const { targets } = await sandbox.api(`/api/pages/${review.pageId}/sharing`);
  const { phone: link } = targets.find((target) => target.name === 'cloudflare');
  expect(redacted(link)).toMatch(/\/s\/…\/\?phone=/);
  return link;
}

async function turnPhoneOn({ page, sandbox, review }) {
  const share = sharePanel(page);
  await share.open();
  await share.panel.getByRole('switch', { name: 'On my phone' }).click();
  await expect(share.panel.getByRole('img', { name: 'QR code' })).toBeVisible();
  await share.close();
  return phoneLink(sandbox, review);
}

// What scanning the code does. The first page it opens is a button.
async function scan(phone, link) {
  await phone.evaluate((address) => globalThis.location.assign(address), link);
  await phone.getByRole('button').tap();
}

async function openOnPhone({ page, sandbox, review, join }) {
  const link = await turnPhoneOn({ page, sandbox, review });
  const phone = await join(PHONE);
  await scan(phone, link);
  await expect(phone.getByRole('button', { name: 'Comment (C)' })).toBeVisible();
  return collaborator(phone);
}

// A page with one public comment, out on Cloudflare: for tests of the link itself, which need no agent.
async function shared({ site, page }) {
  site.write('report.html', reportPage());
  const review = await site.open('report.html', { title: 'Rollout plan' });
  await review.leave('Is Monday too soon?', { mode: 'Comment' });
  const link = await shareOnCloudflare(page);
  return { review, link };
}

const answerOf = async (link) => {
  const response = await fetch(link);
  return response.status;
};

async function deleteByTap(phone, row, yes) {
  await phone.rows.nth(row).locator('.who').tap();
  await phone.card.getByRole('button', { name: 'Delete' }).tap();
  await phone.card.locator('.rowconfirm').getByRole('button', { name: yes, exact: true }).tap();
}

const statusOf = (page) => page.getByRole('status', { name: /^(Agent|fusen)/ });
const toastOf = (page) => page.locator('.toast');
const bodiesOf = async (review) => {
  const threads = await review.threads();
  return threads.map((thread) => thread.body);
};

test('a collaborator opens the Cloudflare link and sees everything but what is private', async ({
  site,
  page,
  cloud,
  join,
  agent,
}) => {
  const { link } = await published({ site, page, agent });
  expect(redacted(link)).toBe(`${cloud.url}/s/…/`);

  const guest = await arrive(join, link);

  await expect(guest.content.locator('#first')).toHaveText('The p99 latency spiked after the deploy.');
  for (const name of [/^Comment \(C\)$/, /^Comments/, /^More$/]) {
    await expect(guest.page.getByRole('button', { name })).toBeVisible();
  }
  await expect(guest.page.getByRole('button', { name: /^Share/ })).toHaveCount(0);
  await expect(statusOf(guest.page)).toHaveCount(0);
  await expect(guest.pins).toHaveCount(1);
  await guest.openThread(1);
  await expect(guest.bodies).toHaveText(['Is Monday too soon?']);
  const given = await givenTo(guest.page);
  expect(given).toContain('Is Monday too soon?');
  expect(given).not.toMatch(/rollback note|the draft/);

  const others = presence(guest.page);
  await expect(others.faces).toHaveAccessibleName('2 here: you, Owner');
  await others.expectPeople(['You', 'Owner'], ['Here now', 'On their computer']);
  await expect(presence(page).faces).toHaveAccessibleName('2 here: you, Guest');
  await expect(toastOf(page)).toContainText('Guest opened the page');
});

test('comments, replies and published updates travel between the owner and a collaborator', async ({
  site,
  page,
  cloud: _cloud,
  join,
  agent,
}) => {
  const { review, link } = await published({ site, page, agent });
  const guest = await arrive(join, link);

  await guest.comment('Who runs the rollback?', { on: '#end', name: 'Ana' });

  await expect
    .poll(async () => {
      const thread = await review.thread('Who runs the rollback?');
      return thread && [thread.author, thread.guestName];
    })
    .toEqual(['guest', 'Ana']);
  const owner = collaborator(page);
  await expect(owner.pins).toHaveCount(2);
  await expect(toastOf(page)).toContainText('Ana commented');
  await presence(page).expectPeople(['You', 'Ana'], ['Here now', 'On the Cloudflare link']);
  await review.showThread(2);
  await owner.reply('I do, from the runbook.');
  await owner.close();
  await guest.openThread(2);
  await expect(guest.bodies).toHaveText(['Who runs the rollback?', 'I do, from the runbook.']);
  await guest.close();

  const heading = guest.content.locator('h1');
  site.write('report.html', reportPage({ version: 'v2' }));
  await sharePanel(page).pill.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(toastOf(guest.page)).toContainText('The owner updated the page');
  await expect(heading).toHaveText('Latency RCA v2');
  await expect(sharePanel(page).pill).toBeHidden();

  site.write('report.html', reportPage({ version: 'v2', style: 'h1{color:green}' }));
  await sharePanel(page).pill.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(heading).toHaveCSS('color', 'rgb(0, 128, 0)');
  await expectMarked(guest.content, 'H1');

  // A part the owner removes leaves its pin where it stood for the collaborator too, and their list says so.
  site.write('report.html', reportPage({ version: 'v3' }).replace('<p id="end">The end.</p>', ''));
  await sharePanel(page).pill.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(heading).toHaveText('Latency RCA v3');
  await expect(guest.pins).toHaveText(['1', '2']);
  await expect(guest.page.getByRole('button', { name: 'Comment 2', exact: true })).toHaveClass(/removed/);
  await guest.page.getByRole('button', { name: /^Comments, 2 open/ }).click();
  const gone = guest.page.getByRole('button', { name: 'This part was removed or moved' });
  await expect(gone).toHaveCount(1);
  await expect(gone).toContainText('I do, from the runbook.');
});

test('a collaborator who leaves the page and comes back sees the version published last', async ({
  site,
  page,
  cloud: _cloud,
  join,
}) => {
  const { link } = await shared({ site, page });
  const guest = await arrive(join, link);
  const heading = guest.content.locator('h1');
  const publish = async (version) => {
    site.write('report.html', reportPage({ version }));
    await sharePanel(page).pill.getByRole('button', { name: 'Publish', exact: true }).click();
    await expect(sharePanel(page).pill).toBeHidden();
  };
  await publish('v2');
  await expect(heading).toHaveText('Latency RCA v2');

  // An update that arrives on the open page is no step in the browser's history: Back leaves the page.
  await guest.page.goBack();
  expect(guest.page.url()).toBe('about:blank');
  await publish('v3');
  await guest.page.goForward();

  await expect(heading).toHaveText('Latency RCA v3');
});

test('the owner’s phone has owner rights: private messages, and deleting what a collaborator wrote', async ({
  site,
  sandbox,
  page,
  cloud: _cloud,
  join,
  agent,
}) => {
  const { review, link } = await published({ site, page, agent });
  const guest = await arrive(join, link);
  await guest.comment('Who runs the rollback?', { on: '#end', name: 'Ana' });

  const phone = await openOnPhone({ page, sandbox, review, join });

  await expect(presence(phone.page).faces).toHaveAccessibleName('2 here: you, Ana');
  await expect(phone.page.locator('.toolbar').getByRole('link')).toHaveCount(0);
  await expect(presence(guest.page).faces).toHaveAccessibleName('2 here: you, Owner');
  await expect(phone.pins).toHaveCount(2);
  await phone.openThread(1);
  await expect(phone.bodies).toHaveText(['Is Monday too soon?', PRIVATE, DRAFT]);
  // For the phone the Worker now holds the private messages, and still gives the collaborator none.
  expect(await givenTo(guest.page)).not.toMatch(/rollback note|the draft/);
  await guest.openThread(1);
  await expect(guest.bodies).toHaveText(['Is Monday too soon?']);
  await guest.close();

  await guest.comment('Please remove this one', { on: '#second' });
  await expect(phone.pins).toHaveCount(3);
  await phone.openThread(3);
  await deleteByTap(phone, 0, 'Delete thread');
  await expect(phone.pins).toHaveCount(2);
  await expect(guest.pins).toHaveCount(2);
  await expect.poll(() => bodiesOf(review)).toEqual(['Is Monday too soon?', 'Who runs the rollback?']);

  await guest.openThread(2);
  await guest.reply('I can, if needed.');
  await guest.reply('Thanks, that works.');
  await phone.openThread(2);
  await expect(phone.rows).toHaveCount(3);
  await deleteByTap(phone, 2, 'Delete');
  await expect(phone.rows).toHaveCount(2);
  await expect(phone.pins).toHaveCount(2);
  await expect(guest.rows).toHaveCount(2);
  await expect.poll(() => review.answers('Who runs the rollback?')).toEqual(['I can, if needed.']);

  await guest.askDelete(0);
  await expect(guest.card.locator('.rowconfirm > span').first()).toHaveText(
    'Others replied, so it shows as “Message deleted”.',
  );
  await guest.card.locator('.rowconfirm').getByRole('button', { name: 'Delete' }).click();
  await expect(guest.bodies.first()).toHaveText('Message deleted');
  await expect.poll(() => bodiesOf(review)).toEqual(['Is Monday too soon?', '']);
  await review.showThread(2);
  await expect(collaborator(page).bodies.first()).toHaveText('Message deleted');
});

test('the collaborator carries on while fusen is off, and it all arrives when it is back', async ({
  site,
  sandbox,
  page,
  cloud: _cloud,
  join,
  agent,
}) => {
  const { review, link } = await published({ site, page, agent });
  const guest = await arrive(join, link);
  const others = presence(guest.page);
  const phone = await openOnPhone({ page, sandbox, review, join });

  await page.goto('about:blank');
  await others.faces.click();
  await expect(guest.page.getByRole('dialog', { name: "Who's here" }).locator('.prow small')).toHaveText([
    'Here now',
    'On their phone',
  ]);
  await others.faces.click();
  await phone.page.goto('about:blank');
  await expect(others.faces).toBeHidden();
  await review.open();
  await expect(others.faces).toHaveAccessibleName('2 here: you, Owner');

  await sandbox.fusen(['stop']);
  await expect(others.faces).toBeHidden();
  await guest.comment('Anyone around?', { on: '#title', name: 'Ana' });
  await visit(phone.page, link);
  await expect(statusOf(phone.page)).toHaveAccessibleName('Agent isn’t connected');

  await sandbox.fusen(['open', 'report.html', '--session', 'web', '--title', 'Rollout plan']);
  await expect.poll(() => bodiesOf(review)).toEqual(['Is Monday too soon?', 'Anyone around?']);
  await expect(collaborator(page).pins).toHaveCount(2);
  await expect(statusOf(page)).toHaveAccessibleName('Agent isn’t connected');
  await expect(statusOf(phone.page)).toHaveAccessibleName('Agent isn’t connected');
  await review.listenTo(agent);
  await expect(statusOf(page)).toHaveAccessibleName('Agent is listening (Claude Code)');
  await expect(statusOf(phone.page)).toHaveAccessibleName('Agent is listening (Claude Code)');
});

test('a link that expires stops working even with fusen off, and turning Cloudflare off takes it down', async ({
  site,
  sandbox,
  page,
  cloud,
  join,
  agent,
}) => {
  const { review, link } = await published({ site, page, agent });
  const guest = await arrive(join, link);
  const answer = () => answerOf(link);
  expect(await answer()).toBe(200);

  // As if its time had run out while the laptop was off, when only the Worker can refuse.
  await sandbox.fusen(['stop']);
  const yesterday = new Date(Date.now() - 86_400_000).toISOString();
  const expired = await cloud.owner('PATCH', `/pages/${review.pageId}`, { expiresAt: yesterday });
  expect(expired.status).toBe(200);

  await expect(guest.page.locator('body')).toContainText(/This link has expired|This link doesn't work/);
  await expect(guest.page.locator('fusen-root')).toHaveCount(0);
  expect([404, 410]).toContain(await answer());

  await sandbox.fusen(['open', 'report.html', '--session', 'web', '--title', 'Rollout plan']);
  await review.open();
  // While the page is on Cloudflare it stays in fusen: removing it would leave a link nobody could take down.
  const pages = page.getByRole('dialog', { name: 'Pages' });
  const row = pages.getByRole('option');
  await page.keyboard.press('p');
  await row.getByRole('button', { name: 'Remove from fusen' }).click();
  await expect(row).toContainText('It’s published on Cloudflare. Take it down from Share first.');
  await expect(row.getByRole('button', { name: 'Remove', exact: true })).toBeDisabled();
  await row.getByRole('button', { name: 'Cancel' }).click();
  await page.keyboard.press('Escape');

  const share = sharePanel(page);
  await share.open();
  await share.turnOff('Cloudflare');
  await expect.poll(answer).toBe(404);
  await share.close();
  await page.keyboard.press('p');
  await row.getByRole('button', { name: 'Remove from fusen' }).click();
  await row.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect
    .poll(async () => {
      const overview = await sandbox.api('/api/overview');
      return overview.pages;
    })
    .toEqual([]);
});

test('one Publish update reaches the wifi link and the Cloudflare link, and switches nothing', async ({
  site,
  sandbox,
  page,
  cloud: _cloud,
  join,
}) => {
  site.write('report.html', reportPage());
  const review = await site.open('report.html', { title: 'Rollout plan' });
  await needsWifi(sandbox, review.pageId);
  const share = sharePanel(page);
  await share.open();
  const wifi = await share.turnOn('Same wifi');
  site.write('report.html', reportPage({ version: 'v2' }));
  await expect(share.note).toHaveText(/not published$/);

  // Turning on a second place gives it the version the first has, not the edit that nobody published.
  await share.place('Cloudflare').click();
  await expect(share.confirm).toContainText('Shares version 1 here.');
  await share.confirm.getByRole('button', { name: 'Turn on' }).click();
  await expect(share.place('Cloudflare')).toBeChecked();
  const cloudLink = await share.row('Cloudflare').getByRole('textbox', { name: 'Link' }).inputValue();
  const guests = [await arrive(join, wifi), await arrive(join, cloudLink)];
  for (const guest of guests) {
    await expect(guest.content.locator('h1')).toHaveText('Latency RCA v1');
  }

  await share.panel.getByRole('button', { name: 'Publish update' }).click();

  await expect(share.version).toHaveText('Version 2');
  await expect(share.note).toHaveText('Up to date');
  for (const guest of guests) {
    await expect(guest.content.locator('h1')).toHaveText('Latency RCA v2');
  }
  await expect(share.place('Same wifi')).toBeChecked();
  await expect(share.place('Cloudflare')).toBeChecked();
  await expect(share.place('GitHub gist')).not.toBeChecked();
});

test('a place that can’t take an update holds back no other, and catches up on the next publish', async ({
  site,
  sandbox,
  page,
  door,
  join,
}) => {
  site.write('report.html', reportPage());
  const review = await site.open('report.html', { title: 'Rollout plan' });
  await needsWifi(sandbox, review.pageId);
  const share = sharePanel(page);
  await share.open();
  const wifi = await share.turnOn('Same wifi');
  await share.place('Cloudflare').click();
  await share.confirm.getByRole('button', { name: 'Turn on' }).click();
  await expect(share.place('Cloudflare')).toBeChecked();
  const cloudLink = await share.row('Cloudflare').getByRole('textbox', { name: 'Link' }).inputValue();
  const near = await arrive(join, wifi);
  const far = await arrive(join, cloudLink);
  const behind = share.row('Cloudflare').locator('.note.warn').filter({ hasText: 'Still on version' });
  const publish = share.panel.getByRole('button', { name: 'Publish update' });

  door.shut();
  site.write('report.html', reportPage({ version: 'v2' }));
  await expect(share.note).toHaveText(/not published$/);
  await publish.click();

  await expect(page.locator('.toast')).toContainText('Version 2 is on Same wifi, but not on Cloudflare: ');
  await expect(share.version).toHaveText('Version 2');
  await expect(share.note).toHaveText('Not on Cloudflare yet');
  await expect(behind).toHaveText('Still on version 1. Publish again to update it.');
  await expect(share.row('Same wifi').locator('.note.warn')).toHaveCount(0);
  await expect(near.content.locator('h1')).toHaveText('Latency RCA v2');
  await expect(far.content.locator('h1')).toHaveText('Latency RCA v1');
  await share.close();
  await expect(share.pill).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Share · not on Cloudflare yet' }).locator('.pdot')).toBeVisible();

  door.open();
  await share.open();
  await publish.click();

  await expect(share.note).toHaveText('Up to date');
  await expect(share.version).toHaveText('Version 2');
  await expect(behind).toHaveCount(0);
  await expect(publish).toBeDisabled();
  await expect(far.content.locator('h1')).toHaveText('Latency RCA v2');
});

test('a new phone code shuts out the old phone, and a code opens on one device only', async ({
  site,
  sandbox,
  page,
  cloud: _cloud,
  join,
}) => {
  const { review } = await shared({ site, page });
  const old = await openOnPhone({ page, sandbox, review, join });
  await expect(statusOf(old.page)).toBeVisible();
  const oldLink = await phoneLink(sandbox, review);

  const second = await join(PHONE);
  await scan(second, oldLink);
  await expect(second.locator('body')).toContainText('This phone link was already opened on another device.');
  await expect(second.getByRole('button', { name: 'Comment (C)' })).toHaveCount(0);

  const share = sharePanel(page);
  await share.open();
  await share.panel.getByRole('button', { name: 'New code' }).click();

  await expect(toastOf(old.page)).toContainText(
    'This phone link was replaced. Scan the new code to keep owner controls.',
  );
  // It carries on as anyone on the link would, without the owner's controls.
  await expect(statusOf(old.page)).toHaveCount(0);
  await expect(old.pins).toHaveCount(1);
  await expect.poll(() => phoneLink(sandbox, review)).not.toBe(oldLink);
  const next = await join(PHONE);
  await scan(next, await phoneLink(sandbox, review));
  await expect(statusOf(next)).toBeVisible();
});

test('an ask with no answer: the owner’s phone says so, and a collaborator can’t ask again', async ({
  site,
  sandbox,
  page,
  cloud: _cloud,
  join,
  agent,
}) => {
  site.write('report.html', reportPage());
  const review = await site.open('report.html', { title: 'Rollout plan' });
  const turn = await review.listenTo(agent);
  await review.leave('Is Monday too soon?');
  await turn.handedOver;
  await agent.startDeafTurn();
  await agent.endTurn();
  await expect(review.pin(1)).toHaveClass(/noanswer/);
  await review.showThread(1);
  await expect(review.card.getByRole('button', { name: 'Ask again' })).toBeVisible();
  await page.keyboard.press('Escape');
  const link = await shareOnCloudflare(page);

  const phone = await openOnPhone({ page, sandbox, review, join });

  await expect(phone.page.getByRole('button', { name: 'Comment 1', exact: true })).toHaveClass(/noanswer/);
  await phone.openThread(1);
  await expect(phone.card.locator('.label')).toHaveText('No answer');
  await expect(phone.card).toContainText('The agent stopped before it answered.');
  await expect(phone.card.getByRole('button', { name: 'Ask again' })).toHaveCount(0);

  const guest = await arrive(join, link);
  const thread = await review.thread('Is Monday too soon?');
  await guest.openThread(1);
  await expect(guest.card).not.toContainText(/No answer|The agent stopped/);
  expect(await askAgainAsGuest(guest.page, review.pageId, thread.id)).toEqual([404, 404]);
  expect(await review.thread('Is Monday too soon?')).toEqual(thread);
});

test('a page the Worker lost gets a red dot, and off and on puts it up again', async ({ site, page, cloud, join }) => {
  const { review, link } = await shared({ site, page });
  const share = sharePanel(page);
  const lost = await cloud.owner('DELETE', `/pages/${review.pageId}`);
  expect(lost.ok).toBe(true);
  // fusen finds out when it next has something to tell the Worker.
  await review.leave('Anyone?', { on: '#end', mode: 'Comment' });

  await expect(share.tool).toHaveAccessibleName('Share · the Cloudflare link doesn’t work');
  await expect(share.tool.locator('.stuck')).toBeVisible();
  await share.open();
  const row = share.row('Cloudflare');
  await expect(row).toContainText('The link doesn’t work');
  await expect(row.locator('.note.warn')).toContainText('Your Worker no longer has this page.');
  await expectLearnMore(row, 'troubleshooting/#a-cloudflare-link-has-a-problem');

  await share.turnOff('Cloudflare');
  const again = await share.turnOn('Cloudflare');

  await expect(share.tool.locator('.stuck')).toHaveCount(0);
  expect(again === link, 'the link is a new one').toBe(false);
  const guest = await arrive(join, again);
  await expect(guest.pins).toHaveCount(2);
});

test('a Worker whose secret changed is named in Share, until fusen has the right one again', async ({
  site,
  sandbox,
  page,
  cloud: _cloud,
}) => {
  const { review } = await shared({ site, page });
  const file = path.join(sandbox.env.FUSEN_HOME, 'cloudflare.secret');
  const secret = fs.readFileSync(file, 'utf8');
  const warnings = async () => {
    const { targets } = await sandbox.api(`/api/pages/${review.pageId}/sharing`);
    return targets.find((target) => target.name === 'cloudflare').warnings.length;
  };
  const share = sharePanel(page);
  const row = share.row('Cloudflare');

  await sandbox.fusen(['stop']);
  fs.writeFileSync(file, 'another-secret\n');
  await sandbox.serve();
  await expect.poll(warnings).toBe(1);
  await review.open();
  await share.open();
  await expect(row.locator('.note.warn')).toContainText(LOST_WORKER);
  await expectLearnMore(row, 'troubleshooting/#a-cloudflare-link-has-a-problem');

  await sandbox.fusen(['stop']);
  fs.writeFileSync(file, secret);
  await sandbox.serve();
  await review.open();
  await share.open();
  await expect(share.place('Cloudflare')).toBeChecked();
  await expect(row.getByRole('textbox', { name: 'Link' })).toBeVisible();
  await expect(row.locator('.note.warn')).toHaveCount(0);
});

test('a link whose Worker fusen lost says only that, and offers the update once the Worker is back', async ({
  site,
  sandbox,
  page,
  cloud: _cloud,
}) => {
  site.write('report.html', reportPage());
  const review = await site.open('report.html', { title: 'Rollout plan' });
  await needsWifi(sandbox, review.pageId);
  const share = sharePanel(page);
  await share.open();
  await share.turnOn('Same wifi');
  await share.place('Cloudflare').click();
  await share.confirm.getByRole('button', { name: 'Turn on' }).click();
  await expect(share.place('Cloudflare')).toBeChecked();
  const file = path.join(sandbox.env.FUSEN_HOME, 'cloudflare.secret');
  const secret = fs.readFileSync(file, 'utf8');
  const isCutOff = async () => {
    const { targets } = await sandbox.api(`/api/pages/${review.pageId}/sharing`);
    return targets.find((target) => target.name === 'cloudflare').cutOff === true;
  };
  const notes = share.row('Cloudflare').locator('.note.warn');
  const publish = share.panel.getByRole('button', { name: 'Publish update' });

  await sandbox.fusen(['stop']);
  fs.writeFileSync(file, 'another-secret\n');
  await sandbox.serve();
  await expect.poll(isCutOff).toBe(true);
  site.write('report.html', reportPage({ version: 'v2' }));
  await review.open();
  await share.open();
  await publish.click();

  await expect(share.version).toHaveText('Version 2');
  await expect(share.note).toHaveText('Not on Cloudflare yet');
  await expect(notes).toHaveCount(1);
  await expect(notes).toContainText(LOST_WORKER);

  await sandbox.fusen(['stop']);
  fs.writeFileSync(file, secret);
  await sandbox.serve();
  await review.open();
  await share.open();
  await expect(notes).toHaveText('Still on version 1. Publish again to update it.');
  await publish.click();

  await expect(share.note).toHaveText('Up to date');
  await expect(notes).toHaveCount(0);
});

test('a link that ran out is simply off, and turning it on brings it back', async ({
  site,
  sandbox,
  page,
  cloud,
  join,
}) => {
  const { review, link } = await shared({ site, page });
  const yesterday = new Date(Date.now() - 86_400_000).toISOString();
  await sandbox.fusen(['stop']);
  editRecord(sandbox, review.pageId, (record) => {
    record.cloudflare.expiresAt = yesterday;
  });
  const expired = await cloud.owner('PATCH', `/pages/${review.pageId}`, { expiresAt: yesterday });
  expect(expired.ok).toBe(true);
  expect(await answerOf(link)).not.toBe(200);
  await sandbox.serve();
  await review.open();
  const share = sharePanel(page);

  await expect(share.tool.locator('.stuck')).toHaveCount(0);
  await share.open();
  await expect(share.place('Cloudflare')).not.toBeChecked();
  await expect(share.row('Cloudflare').locator('.warn')).toHaveCount(0);
  const again = await share.turnOn('Cloudflare');

  expect(again === link, 'the same link as before').toBe(true);
  const guest = await arrive(join, again);
  await expect(guest.pins).toHaveCount(1);
});

// A page with no comments, out on Cloudflare.
async function openShared(site, page, text = reportPage()) {
  site.write('report.html', text);
  const review = await site.open('report.html', { title: 'Rollout plan' });
  return { review, link: await shareOnCloudflare(page) };
}

// Someone on the link, with what tells where their pins are on the page.
async function invite(join, link, watch) {
  const page = await join();
  watch?.(page);
  await visit(page, link);
  const guest = collaborator(page);
  const pin = (number) => guest.page.getByRole('button', { name: `Comment ${number}`, exact: true });
  return { ...guest, ...pinsOf({ page: guest.page, frame: guest.content, pin }) };
}

const recordOf = (sandbox, review) => sandbox.api(`/api/pages/${review.pageId}`);
const hasPhoto = async (review, body) => {
  const thread = await review.thread(body);
  return Boolean(thread?.photo);
};
const isLoaded = (image) => image.complete && image.naturalWidth > 0;

async function openOnCloudflare({ site, page, join }) {
  const { review, link } = await openShared(site, page);
  return { review, invite: (watch) => invite(join, link, watch) };
}

test('on a Cloudflare link, a thread started on an unpublished version is told to nobody until it is published', async ({
  site,
  page,
  agent,
  cloud,
  join,
}) => {
  const { review, invite: someone } = await openOnCloudflare({ site, page, join });
  const workerPhotos = async () => {
    const response = await cloud.owner('GET', `/pages/${review.pageId}/blobs`);
    const { photos } = await response.json();
    return photos;
  };
  await expectHeldUntilPublished({ site, page, agent, review, invite: someone, workerPhotos });
});

for (const [name, expectation] of [
  ['with no place is held too', expectHeldWithNoPlace],
  ['that is resolved before a publish is never published', expectResolvedNeverPublished],
  ['can be published when the page is back as it was', expectOnlyACommentToPublish],
]) {
  test(`on a Cloudflare link, a thread started on an unpublished version ${name}`, async ({
    site,
    page,
    cloud: _cloud,
    join,
  }) => {
    const { review, invite: someone } = await openOnCloudflare({ site, page, join });
    await expectation({ site, page, review, invite: someone });
  });
}

test('on a Cloudflare link, a comment on a tab the owner did not open before publishing keeps its pin', async ({
  site,
  page,
  cloud: _cloud,
  join,
}) => {
  const { review, link } = await openShared(site, page, TWO_TABS);
  await expectPinOnTabTheOwnerDidNotOpen({ site, page, review, invite: () => invite(join, link) });
});

test('on a Cloudflare link, a part that gets a copy beside it is marked unsure for the guest too', async ({
  site,
  page,
  cloud: _cloud,
  join,
}) => {
  const { review, link } = await openShared(site, page, A_SECTION.whole);
  await expectOneOfTwoAlikeForBoth({ site, page, review, guest: await invite(join, link) });
});

test('on a Cloudflare link, a section that is removed is pinned where it stood for the guest too', async ({
  site,
  sandbox,
  page,
  cloud: _cloud,
  join,
}) => {
  const { review, link } = await openShared(site, page, A_SECTION.whole);
  const guest = await invite(join, link);
  await expectRemovedPartPinnedForBoth({ site, sandbox, page, review, guest, thing: A_SECTION });
});

test('on a Cloudflare link, a part the owner rewords and removes by hand has its photos once published', async ({
  site,
  page,
  cloud: _cloud,
  join,
}) => {
  const { review, link } = await openShared(site, page, WHOLE);
  const guest = await invite(join, link);
  await expectChangesForBoth({ site, page, review, guest });
});

test('a Cloudflare link gets no photo of what was never published', async ({ site, page, cloud: _cloud, join }) => {
  const { review, link } = await openShared(site, page, WHOLE);
  const guest = await invite(join, link);
  await expectPublishedPhotosAlone({ site, page, review, guest });
});

test("on a Cloudflare link, a collaborator's comment is pinned by its place for everyone", async ({
  site,
  sandbox,
  page,
  cloud: _cloud,
  join,
}) => {
  const { review, link } = await openShared(site, page);
  const asked = [];
  const watched = async () => {
    const tab = await join();
    asked.push(sourcesAskedBy(tab));
    return tab;
  };
  const ana = await invite(watched, link);
  const sent = ana.page.waitForRequest((request) => request.method() === 'POST' && request.url().endsWith('/comments'));
  const { x, y } = middleOf(await ana.wordBox('#first', 'spiked'));

  await ana.page.mouse.dblclick(x, y);
  await ana.page.getByRole('button', { name: 'Comment', exact: true }).click();
  await ana.post('Which spike?', 'Ana');

  await expect.poll(() => review.thread('Which spike?'), 'the laptop has the comment').toBeTruthy();
  const { id } = await review.thread('Which spike?');
  const record = await recordOf(sandbox, review);
  expect(record.places[id]?.file, 'the laptop has its place').toBeTruthy();
  const posted = await sent;
  const comment = posted.postDataJSON();
  expect(comment.reading, 'no pieces go up').toBeUndefined();
  expect(comment.place.file).toBe(record.places[id].file);
  const bo = await invite(watched, link);
  await expect(bo.pins).toHaveCount(1);
  // A pin of selected words stands just past them.
  await bo.expectPinIn(1, () => bo.wordBox('#first', 'spiked'), 16);
  const given = JSON.parse(await givenTo(bo.page));
  expect(given.places[id], 'the link has the same place').toEqual(record.places[id]);
  expect(asked, 'neither tab asked for a source').toEqual([[], []]);
});

test('on a Cloudflare link, a collaborator’s thread gets its photo, and Before and After of an answer', async ({
  site,
  page,
  cloud: _cloud,
  join,
  agent,
}) => {
  const { review, link } = await openShared(site, page);
  const ana = await invite(join, link);

  await ana.comment('Is this the p99?', { on: '#first', name: 'Ana' });

  await expect.poll(() => hasPhoto(review, 'Is this the p99?'), 'a photo').toBe(true);
  const thread = () => review.thread('Is this the p99?');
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
    await expect.poll(() => shot.evaluate(isLoaded), 'the collaborator sees it').toBe(true);
  }
});

test('on a Cloudflare link, a comment left while fusen is off arrives with its place and photo', async ({
  site,
  sandbox,
  page,
  cloud: _cloud,
  join,
}) => {
  const { review, link } = await openShared(site, page);
  const ana = await invite(join, link);
  await sandbox.fusen(['stop']);

  await ana.comment('Anyone around?', { on: '#first', name: 'Ana' });
  await expect.poll(() => givenTo(ana.page), 'the Worker has the photo').toContain('"photo"');

  await sandbox.fusen(['open', 'report.html', '--session', 'web', '--title', 'Rollout plan']);

  await expect.poll(() => hasPhoto(review, 'Anyone around?'), 'the photo').toBe(true);
  const { id, photo } = await review.thread('Anyone around?');
  const record = await recordOf(sandbox, review);
  expect(record.places[id]?.file, 'its place').toBeTruthy();
  await review.open();
  await review.showThread(1);
  await review.card.getByRole('button', { name: 'Show or hide the photo' }).click();
  await expect(review.card.locator('.views img')).toHaveAttribute('src', new RegExp(`${photo.id}$`));
  await expect.poll(() => review.card.locator('.views img').evaluate(isLoaded), 'the owner sees it').toBe(true);
});
