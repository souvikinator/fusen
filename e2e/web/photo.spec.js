import { expect, test } from '../lib/web-fixtures.js';

const CAUSE = '<p id="cause">The tax service added a second lookup on 12 December.</p>';

const report = ({ number = '840 ms', note = 'up 22% on November', cause = CAUSE } = {}) =>
  `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><title>Latency</title>
<style>
  body { margin: 40px; font: 16px/1.6 system-ui; }
  .stat { display: inline-block; padding: 20px; border: 1px solid #999; border-radius: 12px; }
  .stat b { display: block; font-size: 28px; }
  p { margin: 40px 0; }
</style>
<h1>Checkout latency</h1>
<div class="stat" id="p95"><small>p95 latency</small><b>${number}</b><em>${note}</em></div>
${cause}
<p id="next">Next we cache the tax answer per cart.</p>`;

const ASK = 'Show the last 7 days here';
const GIVE = 2;

const kindOf = (photo) => (photo.isGap ? 'gap' : 'photo');

// What the thread's first message and each of its answers has: a photo, one of a gap, or none.
async function photosOf(review) {
  const { photo, changes = [], replies } = await review.thread(ASK);
  const madeBy = ({ id }) => changes.find((change) => change.answer === id)?.photo;
  return [photo, ...replies.map((reply) => madeBy(reply))].map((taken) => (taken ? kindOf(taken) : 'none'));
}

async function openWithComment(site, { on = '#p95 b' } = {}) {
  site.write('report.html', report());
  const review = await site.open('report.html');
  await review.leave(ASK, { on, mode: 'Comment' });
  await expect.poll(() => photosOf(review), 'a first photo').toEqual(['photo']);
  return { review, asked: await review.thread(ASK) };
}

// A change keeps both of its photos in the card, and shows one.
const shownLens = (review) => review.card.locator('.views .lens:not(.off)');
const shownPhoto = (review) => shownLens(review).locator('img');
const isLoaded = (image) => image.complete && image.naturalWidth > 0;

test('a thread shows a photo from when it was commented, with its thing marked', async ({ site }) => {
  const { review, asked } = await openWithComment(site);
  const { photo } = asked;
  const thing = await review.frame.locator('#p95 b').boundingBox();
  expect(photo.width).toBeGreaterThanOrEqual(520);
  expect(photo.height).toBeGreaterThanOrEqual(312);
  expect(Math.abs(photo.mark.width * photo.width - thing.width), 'the mark is as wide as the thing').toBeLessThan(GIVE);
  expect(Math.abs(photo.mark.height * photo.height - thing.height), 'and as high').toBeLessThan(GIVE);

  await review.showThread(1);
  const shot = review.card.locator('.shot');
  await expect(shot).toContainText('Photo from when the comment was made');
  await expect(review.card.locator('.lens .mark')).toBeHidden();
  await review.card.getByRole('button', { name: 'Show or hide the photo' }).click();
  await expect(shownPhoto(review)).toHaveAttribute('src', new RegExp(`/photos/${photo.id}$`));
  await expect.poll(() => shownPhoto(review).evaluate(isLoaded), 'the photo is served').toBe(true);
  await expect(shownLens(review).locator('.mark')).toBeVisible();
  await expect(review.card.getByRole('button', { name: 'Before' })).toHaveCount(0);
});

test('an answer gets a photo only when it changed what the photo shows', async ({ site, agent }) => {
  const { review, asked } = await openWithComment(site);

  await agent.reply(asked.id, 'Which 7 days: the calendar week?');
  site.write('report.html', report({ number: '610 ms', note: 'down 27% on last week' }));
  await agent.reply(asked.id, 'Switched the card to the last 7 days.');
  await expect.poll(() => photosOf(review)).toEqual(['photo', 'none', 'photo']);

  await review.showThread(1);
  const answered = await review.thread(ASK);
  const [first, changed] = [asked.photo, answered.changes[0].photo];
  await expect(review.card.getByRole('button', { name: 'Changed' })).toHaveAttribute('aria-pressed', 'true');
  await expect(review.card.getByRole('button', { name: 'Before' })).toHaveAttribute('aria-pressed', 'true');
  await expect(shownPhoto(review)).toHaveAttribute('src', new RegExp(`/photos/${first.id}$`));
  await review.card.getByRole('button', { name: 'After' }).click();
  await expect(shownPhoto(review)).toHaveAttribute('src', new RegExp(`/photos/${changed.id}$`));
  expect(changed.shows).not.toBe(first.shows);

  site.write('report.html', report({ number: '610 ms', note: 'down 27% on last week, 840 ms before' }));
  await agent.reply(asked.id, 'Added the number from before.');
  await expect.poll(() => photosOf(review)).toEqual(['photo', 'none', 'photo', 'photo']);
  await review.showThread(1);
  await expect(review.card.getByRole('button', { name: 'Change 1' })).toHaveAttribute('aria-pressed', 'false');
  await expect(review.card.getByRole('button', { name: 'Change 2' })).toHaveAttribute('aria-pressed', 'true');
  await expect(review.card.locator('.stepper')).toContainText('Change 2 of 2');
  await review.card.getByRole('button', { name: 'Change 1' }).click();
  await expect(shownPhoto(review)).toHaveAttribute('src', new RegExp(`/photos/${first.id}$`));

  await review.card.getByRole('button', { name: 'Open big' }).click();
  const big = review.page.getByRole('dialog', { name: 'Before and after' });
  await expect(big.locator('.lens img')).toHaveCount(2);
  await review.page.keyboard.press('Escape');
  await expect(big).toHaveCount(0);
  await expect(review.card).toBeVisible();
});

test('the answer that removed the thing shows where it was', async ({ site, agent }) => {
  const { review, asked } = await openWithComment(site, { on: '#cause' });

  site.write('report.html', report({ cause: '' }));
  await agent.reply(asked.id, 'Removed it until we have numbers.');
  await expect.poll(() => photosOf(review)).toEqual(['photo', 'gap']);

  await review.showThread(1);
  await expect(review.card.getByRole('button', { name: 'Removed' })).toBeVisible();
  await review.card.getByRole('button', { name: 'After' }).click();
  await expect(shownLens(review).locator('.gapmark')).toBeVisible();
});
