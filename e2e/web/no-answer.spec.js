import { reviewPage } from '../lib/review-page.js';
import { expect, test } from '../lib/share-fixtures.js';
import { askAgainAsGuest, collaborator, needsWifi, sharePanel, visit } from '../lib/sharing.js';

const PAGE = `<!doctype html><title>No answer</title>
<style>body{margin:0;font:16px/1.5 sans-serif} p{margin:0;padding:24px 40px}</style>
<p id="first">The first sentence the agent is asked about.</p>
<p id="second">The second sentence the agent is asked about.</p>`;

function report(site) {
  site.write('report.html', PAGE);
  return site.open('report.html', { title: 'No answer' });
}

// The turn that got the ask. First the agent reports its earlier turn's end once more, as Pi does, which must not
// count as the end of this one.
async function takesTurn(review, agent) {
  await agent.endTurn();
  await expect(review.status).toHaveAccessibleName(/^Agent isn’t connected/);
  const turn = agent.startTurn();
  await expect(review.status).toHaveAccessibleName(/^Agent is working/);
  return turn;
}

const isMarked = async (review, body) => {
  const thread = await review.thread(body);
  return Boolean(thread.unansweredAt);
};

test('an ask the agent stopped on says No answer, and Ask again gets one', async ({ site, agent, page }) => {
  const review = await report(site);
  const first = await review.listenTo(agent);
  const ask = 'The first sentence';
  await review.leave(ask);
  expect(await first.handedOver).toContain(ask);
  const second = await takesTurn(review, agent);
  const confirm = review.card.locator('.rowconfirm');
  const trash = review.card.getByRole('button', { name: 'Delete message' });

  await expect(review.pin(1)).toHaveClass(/working/);
  await expect(review.status).toHaveAccessibleName('Agent is working on 1');
  await review.showThread(1);
  await trash.click();
  await expect(confirm.locator('span').first()).toHaveText(
    'This deletes the whole thread. The agent is working on this. Its answer will be dropped.',
  );
  await confirm.getByRole('button', { name: 'Cancel' }).click();
  await agent.endTurn();

  await expect(review.pin(1)).toHaveClass(/noanswer/);
  expect(await isMarked(review, ask)).toBe(true);
  await expect(review.status).toHaveAccessibleName(/^Agent is listening/);
  await review.showThread(1);
  const again = review.card.getByRole('button', { name: 'Ask again' });
  const note = review.card.getByText('The agent stopped before it answered.');
  await expect(review.card.locator('.label')).toHaveText('No answer');
  await expect(note).toBeVisible();
  const above = await again.boundingBox();
  const below = await review.card.getByRole('textbox').boundingBox();
  expect(above.y).toBeLessThan(below.y);
  await trash.click();
  await expect(confirm.locator('span').first()).toHaveText('This deletes the whole thread.');
  await confirm.getByRole('button', { name: 'Cancel' }).click();
  await review.card.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: /^Comments/ }).click();
  const row = page.getByRole('dialog', { name: 'Comments' }).locator('.citem');
  await expect(row.locator('.label')).toHaveText('No answer');
  await expect(row.locator('.mp')).toHaveClass(/noanswer/);

  await review.showThread(1);
  await again.click();
  expect(await second.handedOver).toContain(ask);
  await expect(again).toHaveCount(0);
  await expect(note).toHaveCount(0);
  await expect(review.card.locator('.label', { hasText: 'No answer' })).toHaveCount(0);
  expect(await isMarked(review, ask)).toBe(false);

  await takesTurn(review, agent);
  const thread = await review.thread(ask);
  await agent.reply(thread.id, 'The number is right.');
  await expect(review.card.locator('.msg .av.agent')).toHaveCount(1);
  await agent.endTurn();
  await expect(review.status).toHaveAccessibleName(/^Agent is listening/);
  expect(await isMarked(review, ask)).toBe(false);
  await expect(review.pin(1)).not.toHaveClass(/noanswer|working|queued/);
});

test('an answer that comes late takes No answer off', async ({ site, agent }) => {
  const review = await report(site);
  const first = await review.listenTo(agent);
  const ask = 'The second sentence';
  await review.leave(ask, { on: '#second' });
  await first.handedOver;
  await takesTurn(review, agent);
  await agent.endTurn();
  await expect(review.pin(1)).toHaveClass(/noanswer/);

  const thread = await review.thread(ask);
  await agent.reply(thread.id, 'Late, but right.');

  await expect(review.pin(1)).not.toHaveClass(/noanswer/);
});

async function askAgain(review) {
  await review.showThread(1);
  await review.card.getByRole('button', { name: 'Ask again' }).click();
}

// Both asks wait before anyone listens, so one turn is handed both and stops on both.
test('Ask again sends only the thread it is pressed on, and only what was left unanswered', async ({ site, agent }) => {
  const review = await report(site);
  await review.leave('About the first');
  await review.leave('About the second', { on: '#second' });
  const first = await review.listenTo(agent);
  const given = await first.handedOver;
  expect(given).toContain('About the first');
  expect(given).toContain('About the second');
  const second = await takesTurn(review, agent);
  await agent.endTurn();
  await expect(review.pin(1)).toHaveClass(/noanswer/);
  await expect(review.pin(2)).toHaveClass(/noanswer/);

  await askAgain(review);
  const again = await second.handedOver;
  expect(again).toContain('About the first');
  expect(again).not.toContain('About the second');
  await expect(review.pin(2)).toHaveClass(/noanswer/);
  expect(await isMarked(review, 'About the second')).toBe(true);

  // A thread whose first ask was answered and whose follow-up was not.
  const third = await takesTurn(review, agent);
  const { id } = await review.thread('About the first');
  await agent.reply(id, 'The first is right.');
  await review.followUp(1, 'And since when?');
  await agent.endTurn();
  expect(await third.handedOver).toContain('And since when?');
  const fourth = await takesTurn(review, agent);
  await agent.endTurn();
  await expect(review.pin(1)).toHaveClass(/noanswer/);
  const before = await review.thread('About the first');

  await askAgain(review);
  const followUp = await fourth.handedOver;
  expect(followUp).toMatch(/\(new\):\s*\n.*And since when\?/);
  expect(followUp.match(/Follow-up in the thread/g)).toHaveLength(1);
  expect(followUp).not.toContain(`[${id}]`);
  const after = await review.thread('About the first');
  expect(after.sentAt).toBe(before.sentAt);
  expect(after.replies.at(-1).sentAt).not.toBe(before.replies.at(-1).sentAt);
});

test('a new ask, or resolving and reopening, in a thread that says No answer', async ({ site, agent, page }) => {
  const review = await report(site);
  const first = await review.listenTo(agent);
  await review.leave('About the first');
  await first.handedOver;
  const second = await takesTurn(review, agent);
  await agent.endTurn();
  const label = review.card.locator('.label');
  const again = review.card.getByRole('button', { name: 'Ask again' });
  const list = page.getByRole('dialog', { name: 'Comments' });
  const comments = page.getByRole('button', { name: /^Comments/ });

  await review.showThread(1);
  await expect(label).toHaveText('No answer');
  await review.card.getByRole('button', { name: 'Resolve' }).click();
  await expect(review.pins).toHaveCount(0);
  await comments.click();
  await list.getByRole('tab', { name: 'Resolved 1' }).click();
  await expect(list.locator('.citem .label')).toHaveText('Resolved');
  await expect(list.locator('.citem .mp')).toHaveClass(/resolved/);
  await list.locator('.citem').click();
  await expect(label).toHaveText('Resolved');
  await expect(again).toHaveCount(0);
  await review.card.getByRole('button', { name: 'Reopen' }).click();
  await expect(review.pin(1)).toHaveClass(/noanswer/);
  await review.showThread(1);
  await expect(label).toHaveText('No answer');
  await expect(again).toBeVisible();
  await comments.click();
  await list.getByRole('tab', { name: 'Open 1' }).click();
  await expect(list.locator('.citem .label')).toHaveText('No answer');

  await review.followUp(1, 'Once more, then');
  expect(await second.handedOver).toContain('Once more, then');
  await takesTurn(review, agent);
  const { replies } = await review.thread('About the first');
  await agent.reply(replies[0].id, 'Answered now.');
  await agent.endTurn();
  await expect(review.status).toHaveAccessibleName(/^Agent is listening/);
  await review.showThread(1);
  await expect(review.card.locator('.msg')).toHaveCount(3);
  await expect(label.filter({ hasText: 'No answer' })).toHaveCount(0);
  await expect(again).toHaveCount(0);
  await expect(review.pin(1)).not.toHaveClass(/noanswer/);
});

test('Ask again in one tab reaches the other, and works a second time', async ({ site, sandbox, agent, context }) => {
  const review = await report(site);
  const tab = await context.newPage();
  const other = reviewPage({ page: tab, sandbox, pageId: review.pageId });
  await other.open();
  const first = await review.listenTo(agent);
  await review.leave('About the first');
  await first.handedOver;
  const second = await takesTurn(review, agent);
  await agent.endTurn();
  await other.showThread(1);
  const elsewhere = other.card.getByRole('button', { name: 'Ask again' });
  await expect(elsewhere).toBeVisible();

  await askAgain(review);

  await expect(elsewhere).toHaveCount(0);
  await expect(other.card.locator('.label', { hasText: 'No answer' })).toHaveCount(0);
  await expect(other.pin(1)).not.toHaveClass(/noanswer/);
  expect(await second.handedOver).toContain('About the first');
  const third = await takesTurn(review, agent);
  await agent.endTurn();
  await expect(elsewhere).toBeVisible();

  await askAgain(review);
  expect(await third.handedOver).toContain('About the first');
  await takesTurn(review, agent);
  const { id } = await review.thread('About the first');
  await agent.reply(id, 'Third time.');
  await agent.endTurn();
  await expect(other.card.locator('.msg .body').last()).toHaveText('Third time.');
  await expect(elsewhere).toHaveCount(0);
});

test('a private ask stays private when asked again, and outlasts a restart of fusen', async ({
  site,
  sandbox,
  agent,
}) => {
  const review = await report(site);
  await agent.startDeafTurn();
  await review.leave('Only for me', { mode: 'Ask agent privately' });
  // This turn ends first: listenTo takes the page showing work as proof that its own turn has started.
  await agent.endTurn();
  await expect(review.status).toHaveAccessibleName(/^Agent isn’t connected/);
  const first = await review.listenTo(agent);
  expect(await first.handedOver).toContain('It is private');
  await agent.startDeafTurn();
  await agent.endTurn();
  await expect(review.pin(1)).toHaveClass(/noanswer/);

  await askAgain(review);
  await expect(review.pin(1)).toHaveClass(/queued/);
  await sandbox.fusen(['stop']);
  await sandbox.serve();
  const waiting = await review.thread('Only for me');
  expect(waiting).toMatchObject({ private: true, status: 'sent' });
  await review.open();
  await expect(review.pin(1)).toHaveClass(/queued/);
  const second = await review.listenTo(agent);

  const given = await second.handedOver;
  expect(given).toContain('Only for me');
  expect(given).toContain('It is private');
  await takesTurn(review, agent);
  await agent.reply(waiting.id, 'Between us.');
  await agent.endTurn();
  const thread = await review.thread('Only for me');
  expect(thread.private).toBe(true);
  expect(thread.replies.map((reply) => reply.private)).toEqual([true]);
});

test('a guest is told nothing about an ask with no answer, and cannot ask again', async ({
  site,
  agent,
  sandbox,
  page,
  join,
}) => {
  const review = await report(site);
  await needsWifi(sandbox, review.pageId);
  const first = await review.listenTo(agent);
  await review.leave('The first sentence');
  await first.handedOver;
  await takesTurn(review, agent);
  await agent.endTurn();
  await expect(review.pin(1)).toHaveClass(/noanswer/);
  const share = sharePanel(page);
  await share.open();
  const link = await share.turnOn('Same wifi');

  const guest = collaborator(await join());
  await visit(guest.page, link);
  const pin = guest.page.getByRole('button', { name: 'Comment 1', exact: true });
  await expect(pin).not.toHaveClass(/noanswer/);
  await guest.openThread(1);
  await expect(guest.card.locator('.label, .unanswered')).toHaveCount(0);
  await guest.page.getByRole('button', { name: /^Comments/ }).click();
  const list = guest.page.getByRole('dialog', { name: 'Comments' });
  await expect(list.locator('.citem')).toHaveCount(1);
  await expect(list).not.toContainText('No answer');

  // Neither by the guest's own address for the page's comments, nor by the owner's.
  const thread = await review.thread('The first sentence');
  const refused = await askAgainAsGuest(guest.page, review.pageId, thread.id);
  expect(refused).toEqual([404, 404]);
  expect(await isMarked(review, 'The first sentence')).toBe(true);
  expect(await review.thread('The first sentence')).toEqual(thread);
});
