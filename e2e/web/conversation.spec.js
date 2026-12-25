import { expect, test } from '../lib/web-fixtures.js';

const PAGE = `<!doctype html><title>Latency RCA</title>
<style>body{font:16px/1.6 system-ui;margin:40px}p{margin:40px 0}</style>
<p id="first">The p99 latency spiked after the deploy.</p><p id="second">The pool size changed on Tuesday.</p>`;

async function reportWithTwoComments(site) {
  site.write('report.html', PAGE);
  const review = await site.open('report.html');
  const plain = await review.post({ body: 'Show p95 too', anchor: { selector: '#first' } });
  const other = await review.post({ body: 'Which pool?', anchor: { selector: '#second' } });
  return { review, plain, other };
}

test('the waiting agent takes the ask, and its answer is announced', async ({ site, agent, page }) => {
  site.write('report.html', PAGE);
  const review = await site.open('report.html');
  await review.post({ body: 'Show p95 too', anchor: { selector: '#first' } });
  const ask = await review.post({ body: 'Name the service', ask: true, anchor: { selector: '#second' } });
  const comments = page.getByRole('button', { name: /^Comments/ });
  const toast = page.locator('.toast');

  const first = await review.listenTo(agent);
  const handed = await first.handedOver;
  expect(handed).toContain('Name the service');
  expect(handed).not.toContain('Show p95 too');
  await expect.poll(() => review.thread('Name the service')).toMatchObject({ status: 'delivered' });
  agent.startTurn();

  await expect(review.status).toHaveAccessibleName('Agent is working on 1');
  await expect(review.status).toContainText('Working');
  await expect(review.status.locator('.spin')).toBeVisible();
  await expect(page.locator('.toolbar')).toHaveClass(/busy/);
  await expect(review.pin(2)).toHaveClass(/working/);
  await expect(review.pin(2).locator('.typing')).toBeVisible();
  await review.pin(2).click();
  await expect(review.card.locator('.label')).toHaveText('Agent is on it');
  await expect(review.card.getByText('Agent is writing')).toBeAttached();

  // While another thread is open, the answer comes in without a toast over it.
  await review.showThread(1);
  await agent.reply(ask.id, 'The service is checkout-api');
  await expect(comments).toHaveAccessibleName(/, 1 new$/);
  await expect(toast.filter({ hasText: 'Agent answered' })).toHaveCount(0);
  await review.card.getByRole('button', { name: 'Close' }).click();
  await expect(toast).toContainText('Agent answered on 2');
  await expect(comments.locator('.newdot')).toBeVisible();
  await toast.getByRole('button', { name: 'Show' }).click();

  await expect(review.card.locator('.tnum')).toHaveText('#2');
  await expect(review.card.locator('.msg .av.agent')).toHaveCount(1);
  await expect(review.card.getByRole('button', { name: 'Resolve' })).toBeVisible();
  await expect(review.card.getByText('Agent is writing')).toHaveCount(0);
  await review.card.getByRole('button', { name: 'Close' }).click();
  await expect(comments.locator('.newdot')).toHaveCount(0);
  await expect(comments).toHaveAccessibleName(/^Comments, \d open$/);
});

test('a private question gets private answers, and one can be made public', async ({ site, agent }) => {
  const { review, plain } = await reportWithTwoComments(site);
  const parts = () =>
    review.card.locator('.msgs > *').evaluateAll((rows) => rows.map((row) => row.className.split(' ', 1)[0]).join(','));
  const lane = review.card.locator('.lane');
  const reply = review.card.getByRole('button', { name: 'Reply', exact: true });

  await review.pin(1).click();
  await expect(reply).toBeVisible();
  await review.send('Is p95 worth adding?', 'Ask agent privately');
  await expect(review.card.getByText('Only you and the agent see this')).toBeVisible();
  await expect(review.card.locator('.rbox')).toHaveClass(/priv/);
  await expect(lane).toContainText('Is p95 worth adding?');
  expect(await parts()).toBe('msg,lane');
  await review.showThread(1);
  await expect(reply, 'a thread opens on Reply again').toBeVisible();

  const turn = await review.listenTo(agent);
  const handed = await turn.handedOver;
  expect(handed).toContain('Is p95 worth adding?');
  expect(handed).toContain('It is private');
  const thread = await review.thread('Show p95 too');
  const privateAsk = thread.replies.find((found) => found.body === 'Is p95 worth adding?');
  await agent.reply(privateAsk.id, 'Yes, p95 shows the slow tail');
  await agent.reply(privateAsk.id, 'The p99 alert is noisy too');
  await expect(lane.locator('.msg')).toHaveCount(3);
  await expect(lane.getByRole('button', { name: 'Make public' })).toHaveCount(2);
  await lane.getByRole('button', { name: 'Make public' }).first().click();
  await expect.poll(parts).toBe('msg,msg,msg,lane');
  await expect(lane).toContainText('The p99 alert is noisy too');

  // A long thread scrolls, and a new reply brings it to the end even when it was scrolled up.
  await agent.reply(plain.id, 'Added p95 to the chart, next to p99, in the same colours as the legend.');
  await agent.reply(plain.id, 'Also moved the alert thresholds into the table under the chart, so they line up.');
  const messages = review.card.locator('.msgs');
  await expect(review.card.locator('.msgs > .msg')).toHaveCount(5);
  expect(await messages.evaluate((box) => box.scrollHeight > box.clientHeight)).toBe(true);
  await messages.hover();
  await review.card.locator('.msgs').evaluate((box) => box.scrollTo(0, 0));
  await agent.reply(plain.id, 'Done: the chart shows both now.');
  await expect(messages.getByText('Done: the chart shows both now.')).toBeInViewport();
  await expect
    .poll(() => messages.evaluate((box) => box.scrollHeight - box.clientHeight - box.scrollTop))
    .toBeLessThan(2);
});

test('go through the Comments list, resolve a thread and reopen it', async ({ site, agent, page }) => {
  const { review } = await reportWithTwoComments(site);
  await review.listenTo(agent);
  await expect(review.status.locator('.dot.listening')).toBeVisible();
  const comments = page.getByRole('button', { name: /^Comments/ });
  const list = page.getByRole('dialog', { name: 'Comments' });

  await comments.click();
  await expect(list.getByRole('tab')).toHaveText(['Open 2', 'Resolved 0', 'All 2']);
  await list.getByRole('button').filter({ hasText: 'Which pool?' }).click();
  await expect(review.card.locator('.tnum')).toHaveText('#2');
  await expect(list).toHaveCount(0);
  await review.card.getByRole('button', { name: 'Resolve' }).click();
  await expect(review.card).toHaveCount(0);
  await expect(review.pins).toHaveCount(1);

  await comments.click();
  await list.getByRole('tab', { name: 'Resolved 1' }).click();
  await expect(list.locator('.citem')).toHaveCount(1);
  await expect(list.locator('.citem .mp')).toHaveClass(/resolved/);

  await list.locator('.citem').click();
  await review.card.getByRole('button', { name: 'Reopen' }).click();
  await expect(review.pins).toHaveCount(2);
  await comments.click();
  await expect(list.getByRole('tab')).toHaveText(['Open 2', 'Resolved 0', 'All 2']);
  await expect(list.locator('.mp.resolved')).toHaveCount(0);
});
