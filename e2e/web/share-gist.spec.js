// The GitHub gist in the Share panel, as far as it goes without GitHub: the login here is one that ran out, which
// fusen knows without asking anybody.
import fs from 'node:fs';
import path from 'node:path';
import { reportPage } from '../lib/page-text.js';
import { expect, test } from '../lib/share-fixtures.js';
import { editRecord, expectLearnMore, needsWifi, sharePanel } from '../lib/sharing.js';

const CLIENT = 'e2e-client';
const LOGIN_EXPIRED = 'GitHub login expired; run fusen connect gist to log in again';
const NO_LOGIN = 'publishing to a gist needs a GitHub login: run fusen connect gist';

// What `fusen connect gist` leaves behind, a long time later: a token that ran out and can't be renewed.
function expiredLogin(sandbox) {
  const home = sandbox.env.FUSEN_HOME;
  const token = { access_token: 'not-a-token', expiry: '2020-01-01T00:00:00Z' };
  fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ clients: { gist: CLIENT } }));
  const logins = JSON.stringify({ gist: { clientId: CLIENT, token } });
  fs.writeFileSync(path.join(home, 'credentials.json'), logins, { mode: 0o600 });
}

test('without a working GitHub login the gist says why, and nothing about the page changing', async ({
  site,
  sandbox,
  page,
}) => {
  site.write('report.html', reportPage());
  const review = await site.open('report.html');
  const share = sharePanel(page);
  await share.open();
  const row = share.row('GitHub gist');
  await expect(row).toContainText(NO_LOGIN);
  await expect(share.place('GitHub gist')).toBeDisabled();

  await sandbox.fusen(['stop']);
  expiredLogin(sandbox);
  await sandbox.serve();
  await review.open();
  await share.open();
  await share.place('GitHub gist').click();
  await share.confirm.getByRole('button', { name: 'Turn on' }).click();

  await expect(row.locator('.note.warn')).toHaveText(LOGIN_EXPIRED);
  await expect(share.place('GitHub gist')).not.toBeChecked();
  await expect(page.getByText('The page changed since you looked.')).toHaveCount(0);
  await expect(share.panel.getByRole('button', { name: 'Check again' })).toHaveCount(0);
});

test('a gist of a page too big for the gist viewer says so', async ({ site, sandbox, page }) => {
  site.write('report.html', reportPage({ extra: `<!--${'x'.repeat(1_000_000)}-->` }));
  const review = await site.open('report.html');
  await needsWifi(sandbox, review.pageId);
  const share = sharePanel(page);
  await share.open();
  // The copy a gist holds is the published one, so the page is published first.
  await share.turnOn('Same wifi');
  await sandbox.fusen(['stop']);
  expiredLogin(sandbox);
  editRecord(sandbox, review.pageId, (record) => {
    const link = 'https://gist.github.com/e2e';
    record.gist = { pageId: review.pageId, gistId: 'e2e', filename: 'report.html', link, version: 1 };
  });
  await sandbox.serve();
  await review.open();

  await share.open();

  const row = share.row('GitHub gist');
  await expect(share.place('GitHub gist')).toBeChecked();
  await expect(row.locator('.note.warn')).toContainText('Too big for the gist viewer, which cuts it off.');
  await expectLearnMore(row, 'sharing/#big-pages');
});
