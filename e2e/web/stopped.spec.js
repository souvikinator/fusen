import { expect, test } from '../lib/web-fixtures.js';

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
