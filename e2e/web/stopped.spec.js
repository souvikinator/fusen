import { expect, test } from '../lib/share-fixtures.js';
import { collaborator, needsWifi, sharePanel, visit } from '../lib/sharing.js';

test('an open page says when fusen stops, and recovers when it is back', async ({ site, sandbox }) => {
  // The page finds the new fusen only when it next tries, which it does less often the longer it has been gone.
  test.slow();
  site.write('report.html', '<!doctype html><title>Report</title><p id="first">Latency went up.</p>');
  const review = await site.open('report.html');
  const stopped = review.status.locator('.dot.stopped');
  await expect(review.status).toHaveAccessibleName(/^Agent isn’t connected/);
  await expect(stopped).toHaveCount(0);

  await sandbox.fusen(['stop']);
  await expect(review.status).toHaveAccessibleName('fusen isn’t running');
  await expect(review.status).toHaveText('fusen isn’t running');
  await expect(stopped).toBeVisible();

  await sandbox.fusen(['open', 'report.html', '--session', 'web']);
  await expect(review.status).toHaveAccessibleName(/^Agent isn’t connected/, { timeout: 40_000 });
  await expect(stopped).toHaveCount(0);
});

test('a comment sent while fusen is stopped stays written, and goes through once it is back', async ({
  site,
  sandbox,
  page,
}) => {
  site.write('report.html', '<!doctype html><title>Report</title><p id="first">Latency went up.</p>');
  const review = await site.open('report.html');
  await review.tool('Comment (C)').click();
  await expect(review.frame.locator('html')).toHaveAttribute('data-fusen-mode', 'comment');
  await review.frame.locator('#first').click();
  const box = review.card.getByRole('textbox', { name: 'Comment' });
  await box.fill('Since when?');
  await sandbox.fusen(['stop']);
  await expect(review.status).toHaveAccessibleName('fusen isn’t running');
  const send = review.card.locator('.ract button').first();

  await send.click();

  await expect(page.locator('.toast')).toContainText("fusen isn't answering. Run fusen open to start it again.");
  await expect(box).toHaveValue('Since when?');
  await sandbox.serve();
  expect(await review.threads()).toEqual([]);
  await send.click();
  await expect(review.pins).toHaveCount(1);
  await expect.poll(async () => Boolean(await review.thread('Since when?'))).toBe(true);
});

test('a collaborator’s tab never says that fusen isn’t running', async ({ site, sandbox, page, join }) => {
  site.write('report.html', '<!doctype html><title>Report</title><p id="first">Latency went up.</p>');
  const review = await site.open('report.html');
  await needsWifi(sandbox, review.pageId);
  const share = sharePanel(page);
  await share.open();
  const link = await share.turnOn('Same wifi');
  const guest = collaborator(await join());
  await visit(guest.page, link);

  await sandbox.fusen(['stop']);
  await expect(review.status).toHaveAccessibleName('fusen isn’t running');

  // The guest's tab has met the stopped fusen too once it fails to post.
  await guest.compose('#first');
  await guest.card.getByRole('textbox', { name: 'Your name' }).fill('Ana');
  await guest.card.getByRole('textbox', { name: 'Comment' }).fill('Anyone?');
  await guest.card.getByRole('button', { name: 'Comment', exact: true }).click();
  await expect(guest.page.locator('.toast')).toContainText("couldn't connect. Check your connection and try again.");
  await expect(guest.page.getByText(/isn’t running|isn't answering/)).toHaveCount(0);
  await expect(guest.page.getByRole('status', { name: /^(Agent|fusen)/ })).toHaveCount(0);
});
