// Sharing through Cloudflare, with fusen's Worker running on this machine.
import { expect, test } from '../lib/local-worker.js';
import { markedTags, reportPage } from '../lib/page-text.js';
import { PHONE } from '../lib/share-fixtures.js';
import { collaborator, givenTo, presence, redacted, sharePanel, visit } from '../lib/sharing.js';

// The Worker takes a while to start the first time, and each test then waits for it and fusen to sync.
test.describe.configure({ mode: 'default' });

const PRIVATE = 'Draft a rollback note for me';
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

// The phone link is only shown as a QR code, so it is read from fusen's record. The first page it opens is a button.
async function openOnPhone({ page, sandbox, review, join }) {
  const share = sharePanel(page);
  await share.open();
  await share.panel.getByRole('switch', { name: 'On my phone' }).click();
  await expect(share.panel.getByRole('img', { name: 'QR code' })).toBeVisible();
  await share.close();
  const { targets } = await sandbox.api(`/api/pages/${review.pageId}/sharing`);
  const { phone: link } = targets.find((target) => target.name === 'cloudflare');
  expect(redacted(link)).toMatch(/\/s\/…\/\?phone=/);
  const phone = await join(PHONE);
  await phone.evaluate((address) => globalThis.location.assign(address), link);
  await phone.getByRole('button').tap();
  await expect(phone.getByRole('button', { name: 'Comment (C)' })).toBeVisible();
  return collaborator(phone);
}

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
  await expect.poll(() => markedTags(guest.content)).toBe('H1');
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
  const answer = async () => {
    const response = await fetch(link);
    return response.status;
  };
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
  const share = sharePanel(page);
  await share.open();
  await share.turnOff('Cloudflare');
  await expect.poll(answer).toBe(404);
});
