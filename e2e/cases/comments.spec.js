import { expect, test } from '../lib/fixtures.js';

test('an ask on an idle chat is answered on the page', async ({ world }) => {
  const review = await world.openPage(await world.startChat());
  const ask = 'What is free? [[say the first plan]]';

  await review.leave(ask);

  await expect.poll(() => review.answers(ask)).toEqual(['the first plan']);
  await review.showThread(1);
  await expect(review.card).toContainText('the first plan');
});

test('an ask during a typed turn waits for it, then is answered', async ({ world }) => {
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
