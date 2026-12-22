import { expect, test } from '../lib/web-fixtures.js';

test('an ask reaches the agent that waits, and its answer shows in the thread', async ({ site, agent }) => {
  site.write('report.html', '<!doctype html><title>Report</title><p id="first">Latency went up.</p>');
  const review = await site.open('report.html');
  const turn = agent.startTurn();
  await expect(review.status).toHaveAccessibleName(/^Agent is working/);
  await agent.endTurn();
  await expect(review.status).toHaveAccessibleName(/^Agent is listening/);

  await review.leave('Why?');

  expect(await turn.handedOver).toContain('Why?');
  const thread = await review.thread('Why?');
  await agent.reply(thread.id, 'The deploy.');
  await review.showThread(1);
  await expect(review.card).toContainText('The deploy.');
});
