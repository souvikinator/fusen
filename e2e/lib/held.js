// A thread the owner starts on an unpublished version of a page, on a link: wifi and Cloudflare must treat it alike.
import { expect } from '@playwright/test';
import { reportPage } from './page-text.js';
import { givenTo, sharePanel } from './sharing.js';

const EARLIER = 'Before the edit';
const HELD = 'About the new part';

const fetched = (tab, path) =>
  tab.evaluate(async (name) => {
    const { fusenApi } = globalThis.document.querySelector('script[data-fusen-page]').dataset;
    const response = await fetch(`${fusenApi}/${name}`);
    return response.status;
  }, path);

const commentList = (guest) => guest.page.getByRole('dialog', { name: 'Comments' });

// The list a guest has while the thread is held: that of before.
async function expectListOfBefore(guest, { id, photo }, asked) {
  await expect(guest.pins).toHaveCount(1);
  await guest.page.getByRole('button', { name: /^Comments/ }).click();
  const list = commentList(guest);
  await expect(list.locator('.citem')).toHaveCount(1);
  await expect(list.getByRole('tab', { name: 'All 1' })).toBeVisible();
  await expect(list.locator('.lhead'), 'nothing is new').toHaveCount(0);
  await guest.page.keyboard.press('Escape');
  const given = await givenTo(guest.page);
  for (const secret of [id, photo, HELD]) {
    expect(given, 'what the link is told').not.toContain(secret);
  }
  expect(
    asked.filter((url) => url.includes(photo)),
    'its photo is not asked for',
  ).toEqual([]);
  expect(await fetched(guest.page, `photos/${photo}`), 'nor given to whoever asks').toBe(404);
}

async function expectThreadThere(guest, { photo }) {
  await expect(guest.content.locator('#added')).toBeVisible();
  await expect(guest.pins).toHaveCount(2);
  await guest.expectPinIn(2, () => guest.boxOf('#added'));
  await guest.page.getByRole('button', { name: /^Comments/ }).click();
  await expect(commentList(guest).locator('.citem.unread', { hasText: HELD }), 'it is news').toHaveCount(1);
  await guest.page.keyboard.press('Escape');
  expect(await fetched(guest.page, `photos/${photo}`)).toBe(200);
}

// invite gives someone on the link, with what tells where their pins are.
export async function expectHeldUntilPublished({ site, page, review, invite }) {
  const askedBy = async () => {
    const asked = [];
    const guest = await invite((tab) => {
      tab.on('request', (request) => {
        asked.push(request.url());
      });
    });
    return { guest, asked };
  };
  const early = await askedBy();
  await review.leave(EARLIER, { mode: 'Comment' });
  await expect(early.guest.pins).toHaveCount(1);
  site.write('report.html', reportPage({ extra: '<p id="added">A second cache is next.</p>' }));
  await expect(review.frame.locator('#added')).toBeVisible();

  await review.leave(HELD, { on: '#added', mode: 'Comment' });
  await expect
    .poll(async () => {
      const found = await review.thread(HELD);
      return Boolean(found.photo);
    }, 'its photo')
    .toBe(true);
  const { id, photo } = await review.thread(HELD);
  const held = { id, photo: photo.id };
  // Said after the held thread: once a guest has this, they have heard of all that came before it.
  const first = await review.thread(EARLIER);
  await review.post({ body: 'Still there?', parentId: first.id });
  await early.guest.openThread(1);
  await expect(early.guest.card).toContainText('Still there?');
  await early.guest.close();

  await expectListOfBefore(early.guest, held, early.asked);
  const late = await askedBy();
  await expectListOfBefore(late.guest, held, late.asked);

  await sharePanel(page).pill.getByRole('button', { name: 'Publish', exact: true }).click();

  await expectThreadThere(early.guest, held);
  await expectThreadThere(late.guest, held);
}
