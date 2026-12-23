import { expect, test } from '../lib/fixtures.js';

const UNFOLLOWED = 'fusen can’t follow its turns; the queue cases cover it';

test('an ask on an idle chat is answered on the page', async ({ world }) => {
  const review = await world.openPage(await world.startChat());
  const ask = 'What is free? [[say the first plan]]';

  await review.leave(ask);

  await expect.poll(() => review.answers(ask)).toEqual(['the first plan']);
  await review.showThread(1);
  await expect(review.card).toContainText('the first plan');
});

test('an ask during a typed turn waits for it, then is answered', async ({ world }) => {
  test.skip(world.agent.queuesAsks, UNFOLLOWED);
  const chat = await world.startChat();
  const review = await world.openPage(chat);
  const hold = world.hold();
  const ask = 'And ten? [[say the second plan]]';
  await chat.type(`[[run ${hold.command}]] [[say typed-done]]`);
  await chat.working();

  await review.leave(ask);

  await expect(review.status).toHaveAccessibleName(/^Agent is working/);
  expect(await review.answers(ask)).toEqual([]);
  hold.release();
  await expect.poll(() => review.answers(ask)).toEqual(['the second plan']);
  await chat.says('typed-done');
});

test('three asks in a row are each answered', async ({ world }) => {
  const review = await world.openPage(await world.startChat());
  const asks = { '#first': 'one? [[say 1]]', '#second': 'two? [[say 2]]', '#third': 'three? [[say 3]]' };

  for (const [on, ask] of Object.entries(asks)) {
    await review.leave(ask, { on });
  }

  await expect
    .poll(() => Promise.all(Object.values(asks).map((ask) => review.answers(ask))))
    .toEqual([['1'], ['2'], ['3']]);
  await expect(review.status).toHaveAccessibleName(/^Agent is listening/);
});

test('a private ask is answered and stays private', async ({ world }) => {
  const review = await world.openPage(await world.startChat());
  const ask = 'Just me? [[say only you]]';

  await review.leave(ask, { mode: 'Ask agent privately' });

  await expect.poll(() => review.answers(ask)).toEqual(['only you']);
  const thread = await review.thread(ask);
  expect([thread.private, thread.replies[0].private]).toEqual([true, true]);
});

test('a plain comment does not wake the agent', async ({ world }) => {
  const review = await world.openPage(await world.startChat());
  const ask = 'Anyone? [[say yes]]';

  await review.leave('A note for people. [[say no]]', { mode: 'Comment' });
  await review.leave(ask, { on: '#second' });

  await expect.poll(() => review.answers(ask)).toEqual(['yes']);
  expect(await review.answers('A note for people. [[say no]]')).toEqual([]);
});

test('an edit by the agent shows on the open page', async ({ world, page }) => {
  const review = await world.openPage(await world.startChat());
  const edit = `printf '<!doctype html><title>Pricing</title><p id="first">Free for a year.</p>' > pricing.html`;

  await review.leave(`Say how long. [[run ${edit}]] [[say done it]]`);

  await expect(page.frameLocator('iframe').locator('#first')).toHaveText('Free for a year.');
});

test('a follow-up in a thread is answered too', async ({ world }) => {
  const review = await world.openPage(await world.startChat());
  const ask = 'Which is cheapest? [[say the first]]';
  await review.leave(ask);
  await expect.poll(() => review.answers(ask)).toEqual(['the first']);

  await review.followUp(1, 'And the dearest? [[say the third]]');

  await expect.poll(() => review.answers(ask)).toContain('the third');
});

test('a resolved thread gets no further turn and shows as resolved', async ({ world, page }) => {
  const review = await world.openPage(await world.startChat());
  const ask = 'Keep it? [[say yes, keep it]]';
  const next = 'Anything else? [[say nothing]]';
  await review.leave(ask);
  await expect.poll(() => review.answers(ask)).toEqual(['yes, keep it']);
  await review.followUp(1, 'Sure? [[say sure]]');
  await expect.poll(() => review.answers(ask)).toContain('sure');
  const answered = await review.answers(ask);

  await review.card.getByRole('button', { name: 'Resolve' }).click();

  await expect(page.getByRole('button', { name: 'Comment 1', exact: true })).toBeHidden();
  await page.getByRole('button', { name: /^Comments/ }).click();
  await page.getByRole('tab', { name: 'Resolved 1' }).click();
  await page.getByRole('dialog', { name: 'Comments' }).getByRole('button').filter({ hasText: 'sure' }).click();
  await expect(review.card).toContainText('Resolved');
  await expect(review.card.getByRole('button', { name: 'Reopen' })).toBeVisible();
  // A later ask is answered after anything resolving would have sent, so by then a turn for it would show.
  await review.leave(next, { on: '#second' });
  await expect.poll(() => review.answers(next)).toEqual(['nothing']);
  await expect(review.status).toHaveAccessibleName(/^Agent is listening/);
  // Twice is the ask and its follow-up, which quotes it.
  expect(world.handOvers(ask)).toBe(2);
  expect(await review.answers(ask)).toEqual(answered);
});

test('a question back from the agent puts the page under Needs you until it is read', async ({ world, page }) => {
  const review = await world.openPage(await world.startChat());
  const ask = 'Raise the price. [[say To how much?]]';
  const pages = page.getByRole('dialog', { name: 'Pages' });
  const needsYou = async () => {
    await page.getByRole('button', { name: 'Pages (P)' }).click();
    await pages.getByRole('button', { name: /^Needs you/ }).click();
  };
  await review.leave(ask);
  await expect.poll(() => review.answers(ask)).toEqual(['To how much?']);

  await needsYou();

  await expect(pages.getByRole('option')).toContainText(['pricing.html']);
  await page.keyboard.press('Escape');
  await review.followUp(1, 'Twelve. [[say twelve it is]]');
  await expect.poll(() => review.answers(ask)).toContain('twelve it is');
  await needsYou();
  await expect(pages).toContainText('Nothing needs you right now');
});

async function middle(found) {
  const box = await found.boundingBox();
  return box.y + box.height / 2;
}

test('a comment stays on its text when the agent edits the page', async ({ world, page }) => {
  const review = await world.openPage(await world.startChat());
  const moved =
    '<!doctype html><title>Pricing</title><h1>Pricing</h1><div style="height:300px">New.</div>' +
    '<section><p id="moved">The second plan costs ten.</p></section><p>The third plan costs fifty.</p>';
  const text = page.frameLocator('iframe').locator('#moved');
  const pin = page.getByRole('button', { name: 'Comment 1', exact: true });
  const before = await middle(page.frameLocator('iframe').locator('#second'));

  await review.leaveOnText(`Move it down. [[run printf '${moved}' > pricing.html]] [[say moved]]`, '#second');

  await expect(text).toBeVisible();
  expect((await middle(text)) - before).toBeGreaterThan(200);
  await expect.poll(async () => Math.abs((await middle(pin)) - (await middle(text)))).toBeLessThan(40);
  await review.showThread(1);
  await expect(review.card).toContainText('The second plan costs ten.');
  await expect(review.card).not.toContainText('Its spot isn’t on the page now');
});
