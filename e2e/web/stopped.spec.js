import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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
  await guest.compose('#first');

  await sandbox.fusen(['stop']);
  await expect(review.status).toHaveAccessibleName('fusen isn’t running');

  // The guest's tab has met the stopped fusen too once it fails to post.
  await guest.card.getByRole('textbox', { name: 'Your name' }).fill('Ana');
  await guest.card.getByRole('textbox', { name: 'Comment' }).fill('Anyone?');
  await guest.card.getByRole('button', { name: 'Comment', exact: true }).click();
  await expect(guest.page.locator('.toast')).toContainText("couldn't connect. Check your connection and try again.");
  await expect(guest.page.getByText(/isn’t running|isn't answering/)).toHaveCount(0);
  await expect(guest.page.getByRole('status', { name: /^(Agent|fusen)/ })).toHaveCount(0);
});

const REPO = fileURLToPath(new URL('../..', import.meta.url));

// Every toast the page shows from now on, in order: one may be gone before a test looks.
async function toastsOf(page) {
  const seen = await page.locator('.ui').evaluateHandle((ui) => {
    const texts = [];
    const note = () => {
      for (const toast of ui.querySelectorAll('.toast')) {
        const text = toast.textContent.trim();
        if (!texts.includes(text)) {
          texts.push(text);
        }
      }
    };
    new MutationObserver(note).observe(ui, { childList: true, subtree: true, characterData: true });
    return texts;
  });
  return async () => {
    const texts = await seen.jsonValue();
    return texts.filter((text) => /fusen|Couldn't/.test(text));
  };
}

const UPDATING = 'fusen is updating…';
const UPDATED = 'fusen was updatedReload';

test.describe('with a later version to update to', () => {
  const later = path.join(REPO, 'dist', `fusen-later-${process.pid}`);

  // Compiling is slow, so it doesn't run on the test's own time.
  test.beforeAll(() => {
    execFileSync('go', ['build', '-ldflags', '-X main.version=v99.0.0', '-o', later, './cmd/fusen'], { cwd: REPO });
  });
  test.afterAll(() => fs.rmSync(later));

  test('while fusen is updated its open pages say so, and offer to reload only once it is back', async ({
    site,
    sandbox,
    page,
    join,
    agent,
  }) => {
    site.write('report.html', '<!doctype html><title>Report</title><p id="first">Latency went up.</p>');
    const review = await site.open('report.html');
    await needsWifi(sandbox, review.pageId);
    const share = sharePanel(page);
    await share.open();
    const link = await share.turnOn('Same wifi');
    await share.close();
    const guest = collaborator(await join());
    await visit(guest.page, link);
    // An agent at work hangs up when fusen stops, which open pages used to be told of too late to ask about.
    agent.startTurn();
    await expect(review.status).toHaveAccessibleName(/^Agent is working/);
    const [ownerToasts, guestToasts] = await Promise.all([toastsOf(page), toastsOf(guest.page)]);
    const program = path.join(sandbox.root, 'bin', 'fusen');
    // As an update does it: the running fusen stays the old one.
    fs.copyFileSync(later, `${program}.new`);
    fs.renameSync(`${program}.new`, program);

    await sandbox.fusen(['stop', '--updating']);

    const toast = page.locator('.toast', { hasText: 'fusen' });
    await expect(toast).toHaveText(UPDATING);
    await expect(review.status).toHaveAccessibleName('fusen is updating');
    await expect(page.getByText('fusen isn’t running')).toHaveCount(0);
    await sandbox.serve();
    await expect(toast).toHaveText(UPDATED);
    await expect(review.status).toHaveAccessibleName(/^Agent/);
    await expect(guest.page.locator('.toast', { hasText: 'fusen' })).toHaveText(UPDATED);
    expect(await ownerToasts()).toEqual([UPDATING, UPDATED]);
    expect(await guestToasts(), 'your fusen is not a collaborator’s to know about').toEqual([UPDATED]);

    await toast.getByRole('button', { name: 'Reload' }).click();
    await expect(toast).toHaveCount(0);
    await expect(review.status).toHaveAccessibleName(/^Agent/);
  });
});

test('the tab an update was started from stops saying so when fusen doesn’t come back', async ({
  site,
  sandbox,
  page,
}) => {
  const to = 'v99.0.0';
  await page.route('**/api/overview', async (route) => {
    const response = await route.fetch();
    const overview = await response.json();
    Object.assign(overview.update, { available: true, latest: to });
    await route.fulfill({ response, json: overview });
  });
  await page.route('**/api/update', (route) => route.fulfill({ json: { to } }));
  site.write('report.html', '<!doctype html><title>Report</title><p id="first">Latency went up.</p>');
  const review = await site.open('report.html');
  const toast = page.locator('.toast', { hasText: 'fusen' });
  await review.tool('More').click();
  await page.getByRole('menuitem', { name: 'Update fusen' }).click();
  await page.getByRole('dialog', { name: 'Update fusen' }).getByRole('button', { name: 'Update' }).click();
  await expect(toast).toHaveText(`Updating fusen to ${to}…`);
  await page.unroute('**/api/overview');

  await sandbox.fusen(['stop']);

  await expect(review.status).toHaveAccessibleName('fusen isn’t running');
  await expect(toast).toHaveCount(0);
});

test('a fusen stopped while the agent works is said to be stopped, with no error about comments', async ({
  site,
  sandbox,
  page,
  agent,
}) => {
  site.write('report.html', '<!doctype html><title>Report</title><p id="first">Latency went up.</p>');
  const review = await site.open('report.html');
  agent.startTurn();
  await expect(review.status).toHaveAccessibleName(/^Agent is working/);
  const toasts = await toastsOf(page);

  await sandbox.fusen(['stop']);

  await expect(review.status).toHaveAccessibleName('fusen isn’t running');
  await sandbox.serve();
  await expect(review.status).toHaveAccessibleName(/^Agent/);
  expect(await toasts()).toEqual([]);
});
