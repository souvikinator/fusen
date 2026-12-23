// The GitHub gist in the Share panel, as far as it goes without GitHub: the login here is one that ran out, which
// fusen knows without asking anybody.
import fs from 'node:fs';
import path from 'node:path';
import { reportPage } from '../lib/page-text.js';
import { expect, test } from '../lib/share-fixtures.js';
import { editRecord, expectLearnMore, needsWifi, sharePanel } from '../lib/sharing.js';

const CLIENT = 'e2e-client';
const LOGIN_EXPIRED = 'GitHub login expired; run fusen connect gist to log in again';

// What `fusen connect gist` leaves behind, a long time later: a token that ran out and can't be renewed.
function expiredLogin(sandbox) {
  const home = sandbox.env.FUSEN_HOME;
  const token = { access_token: 'not-a-token', expiry: '2020-01-01T00:00:00Z' };
  fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ clients: { gist: CLIENT } }));
  const logins = JSON.stringify({ gist: { clientId: CLIENT, token } });
  fs.writeFileSync(path.join(home, 'credentials.json'), logins, { mode: 0o600 });
}

// A gist that is on with the page's first version, as fusen keeps it, without asking GitHub for one.
function gistOn(sandbox, pageId) {
  editRecord(sandbox, pageId, (record) => {
    const link = 'https://gist.github.com/e2e';
    record.gist = { pageId, gistId: 'e2e', filename: 'report.html', link, version: 1 };
  });
}

// Until its switch is pressed, a place nobody connected is only a place to share to. Then it says how to connect it,
// and not in red: nothing is broken.
async function expectAsksToConnect(share, name, line) {
  const row = share.row(name);
  await expect(row.locator('.note')).toHaveCount(0);
  await expect(row).not.toContainText('connect');

  await share.place(name).click();

  await expect(row.locator('.note')).toHaveText(line);
  await expect(row.locator('.note code')).toHaveText(/^fusen connect /);
  await expect(row.locator('.warn')).toHaveCount(0);
  await expect(share.place(name)).not.toBeChecked();
  await expect(share.confirm).toHaveCount(0);
}

test('a place nobody connected says how to connect it once its switch is pressed', async ({ site, page }) => {
  site.write('report.html', reportPage());
  await site.open('report.html');
  const share = sharePanel(page);
  await share.open();

  await expectAsksToConnect(
    share,
    'Cloudflare',
    'Cloudflare isn’t connected yet. Run fusen connect cloudflare in a terminal, then turn this on.',
  );
  await expectAsksToConnect(
    share,
    'GitHub gist',
    'GitHub isn’t connected yet. Run fusen connect gist in a terminal, then turn this on.',
  );
});

test('a GitHub login that ran out is said when the gist is turned on, and nothing about the page changing', async ({
  site,
  sandbox,
  page,
}) => {
  site.write('report.html', reportPage());
  const review = await site.open('report.html');
  await sandbox.fusen(['stop']);
  expiredLogin(sandbox);
  await sandbox.serve();
  await review.open();
  const share = sharePanel(page);
  await share.open();
  const row = share.row('GitHub gist');
  await expect(row.locator('.note')).toHaveCount(0);

  await share.place('GitHub gist').click();

  await expect(row.locator('.note.warn')).toHaveText(LOGIN_EXPIRED);
  await expect(share.place('GitHub gist')).not.toBeChecked();
  await expect(share.confirm).toHaveCount(0);
  await expect(page.getByText('The page changed since you looked.')).toHaveCount(0);
  await expect(share.panel.getByRole('button', { name: 'Check again' })).toHaveCount(0);
});

test('a gist that is on says so when fusen no longer has a GitHub login', async ({ site, sandbox, page }) => {
  site.write('report.html', reportPage());
  const review = await site.open('report.html');
  await sandbox.fusen(['stop']);
  gistOn(sandbox, review.pageId);
  await sandbox.serve();
  await review.open();
  const share = sharePanel(page);

  await share.open();

  const row = share.row('GitHub gist');
  await expect(share.place('GitHub gist')).toBeChecked();
  await expect(row.locator('.note.warn')).toHaveText(
    "fusen lost access to GitHub, so updates don't reach this gist. Run fusen connect gist.",
  );
  await expect(row.getByRole('textbox', { name: 'Link' })).toHaveValue('https://gist.github.com/e2e');
});

test('an update the gist can’t take still reaches wifi, and the gist says which version it is on', async ({
  site,
  sandbox,
  page,
}) => {
  site.write('report.html', reportPage());
  const review = await site.open('report.html');
  await needsWifi(sandbox, review.pageId);
  const share = sharePanel(page);
  await share.open();
  await share.turnOn('Same wifi');
  await sandbox.fusen(['stop']);
  expiredLogin(sandbox);
  gistOn(sandbox, review.pageId);
  await sandbox.serve();
  site.write('report.html', reportPage({ version: 'v2' }));
  await review.open();
  await share.open();
  await expect(share.note).toHaveText(/not published$/);

  await share.panel.getByRole('button', { name: 'Publish update' }).click();

  await expect(page.locator('.toast')).toHaveText(
    `Version 2 is on Same wifi, but not on GitHub gist: ${LOGIN_EXPIRED}`,
  );
  await expect(share.version).toHaveText('Version 2');
  await expect(share.note).toHaveText('Not on GitHub gist yet');
  await expect(share.row('GitHub gist').locator('.note.warn')).toHaveText(
    'Still on version 1. Publish again to update it.',
  );
  await expect(share.row('Same wifi').locator('.note.warn')).toHaveCount(0);
  await expect(share.place('GitHub gist')).toBeChecked();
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
  gistOn(sandbox, review.pageId);
  await sandbox.serve();
  await review.open();

  await share.open();

  const row = share.row('GitHub gist');
  await expect(share.place('GitHub gist')).toBeChecked();
  await expect(row.locator('.note.warn')).toContainText('Too big for the gist viewer, which cuts it off.');
  await expectLearnMore(row, 'sharing/#big-pages');
});
