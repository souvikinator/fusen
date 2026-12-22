import { expect, test } from '../lib/share-fixtures.js';
import { collaborator, needsWifi, sharePanel, visit } from '../lib/sharing.js';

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

test('a guest is told nothing about an ask with no answer', async ({ site, agent, sandbox, page, join }) => {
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
});
