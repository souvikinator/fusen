// A thread the owner starts on an unpublished version of a page stays on the laptop until it is published: wifi and
// Cloudflare links must show it alike. Each takes what a spec has: the owner's review, and invite, which gives someone
// on the link, with what tells where their pins are. workerPhotos, on Cloudflare, is what the Worker was given.
import { expect } from '@playwright/test';
import { reportPage } from './page-text.js';
import { givenTo, sharePanel } from './sharing.js';

const EARLIER = 'Before the edit';
const HELD = 'About the new part';
const ADDED = '<p id="added">A second cache is next.</p>';

const fetched = (tab, path) =>
  tab.evaluate(async (name) => {
    const { fusenApi } = globalThis.document.querySelector('script[data-fusen-page]').dataset;
    const response = await fetch(`${fusenApi}/${name}`);
    return response.status;
  }, path);

const commentList = (tab) => tab.getByRole('dialog', { name: 'Comments' });

async function withList(tab, check) {
  await tab.keyboard.press('Escape');
  await tab.getByRole('button', { name: /^Comments/ }).click();
  await check(commentList(tab));
  await tab.keyboard.press('Escape');
}

// The number the list of a tab gives each of these comments.
async function expectNumbers(tab, numbers) {
  await withList(tab, async (list) => {
    await expect(list.locator('.citem')).toHaveCount(Object.keys(numbers).length);
    for (const [body, number] of Object.entries(numbers)) {
      await expect(list.locator('.citem', { hasText: body }).locator('.mp'), body).toHaveText(String(number));
    }
  });
}

const waiting = (page, text) => expect(sharePanel(page).pill).toContainText(`${text} not published`);

const publish = (page) => sharePanel(page).pill.getByRole('button', { name: 'Publish', exact: true }).click();

// An owner's comment on the part already there, and someone on the link who has it.
async function begin({ review, invite }) {
  const asked = [];
  const guest = await invite((tab) => {
    tab.on('request', (request) => {
      asked.push(request.url());
    });
  });
  await review.leave(EARLIER, { mode: 'Comment' });
  await expect(guest.pins).toHaveCount(1);
  const first = await review.thread(EARLIER);
  return { guest, asked, first };
}

async function edit({ site, review }) {
  site.write('report.html', reportPage({ extra: ADDED }));
  await expect(review.frame.locator('#added')).toBeVisible();
}

// Said after whatever was held: once a guest has this, they have heard of all that came before it.
async function hears(review, guest, first) {
  await review.post({ body: 'Still there?', parentId: first.id });
  await guest.openThread(1);
  await expect(guest.card).toContainText('Still there?');
  await guest.close();
}

// The list a guest has while a thread is held: that of before.
async function expectListOfBefore(guest, secrets) {
  await expect(guest.pins).toHaveCount(1);
  await withList(guest.page, async (list) => {
    await expect(list.locator('.citem')).toHaveCount(1);
    await expect(list.getByRole('tab', { name: 'All 1' })).toBeVisible();
    await expect(list.locator('.lhead'), 'nothing is new').toHaveCount(0);
  });
  const given = await givenTo(guest.page);
  for (const secret of secrets) {
    expect(given, 'what the link is told').not.toContain(secret);
  }
}

const expectNews = (guest) =>
  withList(guest.page, async (list) => {
    await expect(list.locator('.citem.unread', { hasText: HELD }), 'it is news').toHaveCount(1);
  });

async function expectThreadThere(guest) {
  await expect(guest.content.locator('#added')).toBeVisible();
  await expect(guest.pins).toHaveCount(2);
  await guest.expectPinIn(2, () => guest.boxOf('#added'));
  await expectNews(guest);
}

export async function expectHeldUntilPublished({ site, page, agent, review, invite, workerPhotos }) {
  const early = await begin({ review, invite });
  await edit({ site, review });

  await review.leave(HELD, { on: '#added', mode: 'Comment' });
  await waiting(page, '1 change and 1 comment');
  await expect(page.getByRole('button', { name: 'Share · 1 change and 1 comment not published' })).toBeVisible();
  await expectNumbers(page, { [EARLIER]: 1, [HELD]: 2 });
  await expect
    .poll(async () => {
      const found = await review.thread(HELD);
      return Boolean(found.photo);
    }, 'its photo')
    .toBe(true);
  const { id, photo } = await review.thread(HELD);
  const secrets = [id, photo.id, HELD];
  // An answer written ahead in a thread the guest has still reaches them.
  await agent.reply(early.first.id, 'Answered ahead.');
  await early.guest.openThread(1);
  await expect(early.guest.card).toContainText('Answered ahead.');
  await early.guest.close();

  await expectListOfBefore(early.guest, secrets);
  expect(
    early.asked.filter((url) => url.includes(photo.id)),
    'its photo is not asked for',
  ).toEqual([]);
  expect(await fetched(early.guest.page, `photos/${photo.id}`), 'nor given to whoever asks').toBe(404);
  const late = await invite();
  await expectListOfBefore(late, secrets);
  if (workerPhotos) {
    expect(await workerPhotos(), 'the Worker does not have its photo').not.toContain(photo.id);
  }

  await publish(page);

  await expectThreadThere(early.guest);
  await expectThreadThere(late);
  await expectNumbers(early.guest.page, { Answered: 1, [HELD]: 2 });
  expect(await fetched(late.page, `photos/${photo.id}`)).toBe(200);
  if (workerPhotos) {
    expect(await workerPhotos()).toContain(photo.id);
  }
}

// A tab can't always take a place, and the thread is held all the same. Once published it is in the list, with no pin.
export async function expectHeldWithNoPlace({ site, page, review, invite }) {
  const { guest, first } = await begin({ review, invite });
  await edit({ site, review });
  const posted = [];
  await page.route('**/api/pages/*/comments', async (route) => {
    const comment = { ...route.request().postDataJSON(), place: undefined, reading: undefined };
    const postData = JSON.stringify(comment);
    posted.push(JSON.parse(postData));
    await route.continue({ postData });
  });

  await review.leave(HELD, { on: '#added', mode: 'Comment' });
  await waiting(page, '1 change and 1 comment');
  const { id } = await review.thread(HELD);
  expect(
    posted.map((comment) => Object.keys(comment).includes('place')),
    'it was posted with none',
  ).toEqual([false]);
  await hears(review, guest, first);
  await expectListOfBefore(guest, [id, HELD]);

  await publish(page);

  await expect(guest.content.locator('#added')).toBeVisible();
  await expectNews(guest);
  await expect(guest.pins).toHaveCount(1);
}

export async function expectResolvedNeverPublished({ site, page, review, invite }) {
  const { guest, first } = await begin({ review, invite });
  await edit({ site, review });
  await review.leave(HELD, { on: '#added', mode: 'Comment' });
  const { id } = await review.thread(HELD);
  await review.showThread(2);
  await review.card.getByRole('button', { name: 'Resolve' }).click();
  await expect
    .poll(async () => {
      const found = await review.thread(HELD);
      return found.status;
    })
    .toBe('resolved');
  await waiting(page, '1 change');
  await expect(sharePanel(page).pill).not.toContainText('comment');

  await publish(page);

  await expect(guest.content.locator('#added')).toBeVisible();
  await hears(review, guest, first);
  await withList(guest.page, async (list) => {
    await expect(list.getByRole('tab', { name: 'All 1' })).toBeVisible();
    await expect(list.getByRole('tab', { name: 'Resolved 0' })).toBeVisible();
  });
  expect(await givenTo(guest.page)).not.toContain(id);
}

// The file goes back to what is published: no change is left, and the comment still waits.
export async function expectOnlyACommentToPublish({ site, page, review, invite }) {
  const { guest } = await begin({ review, invite });
  await edit({ site, review });
  await review.leave(HELD, { on: '#added', mode: 'Comment' });
  site.write('report.html', reportPage());
  await expect(review.frame.locator('#added')).toHaveCount(0);
  await expect(sharePanel(page).pill).toContainText('1 comment not published · others see version 1');
  await expect(sharePanel(page).pill).not.toContainText('change');
  await review.leave('Back again', { on: '#second', mode: 'Comment' });

  await expect(guest.pins).toHaveCount(2);
  await expectNumbers(guest.page, { [EARLIER]: 1, 'Back again': 2 });
  await expectNumbers(page, { [EARLIER]: 1, 'Back again': 2, [HELD]: 3 });

  await publish(page);

  await expectNumbers(guest.page, { [EARLIER]: 1, [HELD]: 2, 'Back again': 3 });
  await expectNumbers(page, { [EARLIER]: 1, [HELD]: 2, 'Back again': 3 });
  await expect(sharePanel(page).pill).toHaveCount(0);
}
