// A guest's comment on a paragraph that the owner then rewords by hand, and removes: the owner has a photo of each
// change at once, and the guest once it is published. Wifi and Cloudflare links must show it alike.
import { expect } from '@playwright/test';
import { givenTo, sharePanel } from './sharing.js';

const BODY = 'Is this still the plan?';

const pageOf = (middle) => `<!doctype html><title>Latency RCA</title>
<style>body{font:16px/1.6 system-ui;margin:40px}</style>
<h1>Latency RCA</h1>
<p id="first">The p99 latency spiked after the deploy.</p>
${middle}
<p id="end">The end.</p>`;

export const WHOLE = pageOf('<p id="part">A second cache is next.</p>');
const REWORDED = pageOf('<p id="part">A shared queue replaces the second cache.</p>');
const REMOVED = pageOf('');
const RETHOUGHT = pageOf('<p id="part">Two queues replace the second cache.</p>');
const FINAL = RETHOUGHT.replace('The end.', 'The end, for now.');

const changesOf = async (review) => {
  const thread = await review.thread(BODY);
  return thread.changes ?? [];
};

const isLoaded = (image) => image.complete && image.naturalWidth > 0;

async function publish(page) {
  const { pill } = sharePanel(page);
  await pill.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(pill).toHaveCount(0);
}

// The owner's page has photographed the change, and the link is told nothing of it yet.
async function expectWithTheOwnerAlone({ review, guest }, count) {
  await expect
    .poll(async () => {
      const changes = await changesOf(review);
      return changes.length;
    }, 'the owner has the change')
    .toBe(count);
  const changes = await changesOf(review);
  expect(await givenTo(guest.page)).not.toContain(changes.at(-1).photo.id);
  return changes;
}

const expectServed = (card) =>
  expect.poll(() => card.locator('.views .lens:not(.off) img').evaluate(isLoaded), 'the photo is served').toBe(true);

const idsOf = (changes) => changes.map(({ photo }) => photo.id);
const photosOf = (thread) => [thread.photo, ...(thread.changes ?? []).map((change) => change.photo)];

// The owner rewords the part twice and then edits something else, all before publishing. What goes out is the part as it
// was published, photographed anew: neither the wording in between nor the page around the last one.
export async function expectPublishedPhotosAlone({ site, page, review, guest }) {
  await guest.comment(BODY, { on: '#part', name: 'Ana' });
  await expect
    .poll(async () => {
      const thread = await review.thread(BODY);
      return Boolean(thread?.photo);
    }, 'the owner has the comment and its photo')
    .toBe(true);
  site.write('report.html', REWORDED);
  await expectWithTheOwnerAlone({ review, guest }, 1);
  site.write('report.html', RETHOUGHT);
  const drafts = await expectWithTheOwnerAlone({ review, guest }, 2);
  site.write('report.html', FINAL);
  await expect(review.frame.locator('#end')).toHaveText('The end, for now.');

  await publish(page);

  await expect(guest.content.locator('#end')).toHaveText('The end, for now.');
  const told = async () => {
    const { threads, version } = JSON.parse(await givenTo(guest.page));
    return { photos: photosOf(threads[0]), source: version.source };
  };
  await expect
    .poll(async () => {
      const { photos } = await told();
      return photos.length;
    }, 'the first photo and one change')
    .toBe(2);
  const { photos, source } = await told();
  expect(photos[1].source, 'the change is of the copy they see').toBe(source);
  const given = await givenTo(guest.page);
  for (const id of idsOf(drafts)) {
    expect(given, 'no photo of a draft').not.toContain(id);
  }
  await guest.openThread(1);
  await guest.card.getByRole('button', { name: 'After' }).click();
  await expectServed(guest.card);
  const kept = await changesOf(review);
  expect(idsOf(kept), 'the owner keeps theirs').toEqual(idsOf(drafts));
}

export async function expectChangesForBoth({ site, page, review, guest }) {
  await guest.comment(BODY, { on: '#part', name: 'Ana' });
  await expect
    .poll(async () => {
      const thread = await review.thread(BODY);
      return Boolean(thread?.photo);
    }, 'the owner has the comment and its photo')
    .toBe(true);

  site.write('report.html', REWORDED);
  await expectWithTheOwnerAlone({ review, guest }, 1);
  await review.showThread(1);
  await expect(review.card.getByRole('button', { name: 'Before' })).toBeVisible();
  await guest.openThread(1);
  await expect(guest.card.locator('.shot')).toContainText('Photo from when the comment was made');
  await guest.close();

  await publish(page);

  await expect(guest.content.locator('#part')).toHaveText(/^A shared queue/);
  // A click on a pin is lost while a link's page is still placing its pins on a new copy. It has done so once it says
  // what changed, or once the pin of a removed part shows that.
  await expect(guest.page.getByText(/^1 change/)).toBeVisible();
  await guest.openThread(1);
  await guest.card.getByRole('button', { name: 'After' }).click();
  await expectServed(guest.card);
  await guest.close();

  site.write('report.html', REMOVED);
  const [, removal] = await expectWithTheOwnerAlone({ review, guest }, 2);
  expect(removal.photo.isGap).toBe(true);
  await guest.openThread(1);
  await expect(guest.card.locator('.shot')).toHaveAttribute('data-changes', '1');
  await guest.close();

  await publish(page);

  await expect(guest.content.locator('#part')).toHaveCount(0);
  await expect(guest.pins).toHaveClass(/removed/);
  await guest.openThread(1);
  await expect(guest.card.locator('.stepper')).toContainText('Change 2 of 2');
  await guest.card.getByRole('button', { name: 'After' }).click();
  await expect(guest.card.locator('.views .lens:not(.off) .gapmark')).toBeVisible();
  await expectServed(guest.card);
  await guest.card.getByRole('button', { name: 'Show or hide the photo' }).click();
  await expect(guest.card.locator('.shot')).toContainText('Removed or moved, before and after');
}
