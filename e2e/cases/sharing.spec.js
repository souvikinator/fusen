import { expect, test as agents } from '../lib/fixtures.js';
import { join } from '../lib/share-fixtures.js';
import { collaborator, givenTo, needsWifi, sharePanel, visit } from '../lib/sharing.js';

const test = agents.extend({ join });

test('a guest sees the agent’s edit only once the owner publishes it, and never the private ask', async ({
  world,
  page,
  join: joinAsGuest,
}) => {
  const review = await world.openPage(await world.startChat());
  await needsWifi(world.sandbox, review.pageId);
  const share = sharePanel(page);
  await share.open();
  const link = await share.turnOn('Same wifi');
  await share.close();
  const guest = collaborator(await joinAsGuest());
  await visit(guest.page, link);
  const theirs = guest.content.locator('#first');
  await expect(theirs).toHaveText('The first plan costs nothing.');
  const edit = `printf '<!doctype html><title>Pricing</title><p id="first">Free for a year.</p>' > pricing.html`;
  const ask = `Say how long. [[run ${edit}]] [[say done it]]`;

  await review.leave(ask, { mode: 'Ask agent privately' });

  await expect(review.frame.locator('#first')).toHaveText('Free for a year.');
  await expect.poll(() => review.answers(ask)).toEqual(['done it']);
  // fusen has seen the edit, and holds it back from the guest.
  await expect(share.pill).toBeVisible();
  await guest.page.reload();
  await expect(theirs).toHaveText('The first plan costs nothing.');
  await share.pill.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(theirs).toHaveText('Free for a year.');

  await expect(guest.pins).toHaveCount(0);
  expect(await givenTo(guest.page)).not.toMatch(/Say how long|done it/);
});
