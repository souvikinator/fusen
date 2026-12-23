import { expect, test } from '../lib/fixtures.js';

const UNFOLLOWED = 'fusen can’t follow its turns; the queue cases cover it';

test('after a stopped typed turn, an ask is still answered', async ({ world }) => {
  test.skip(world.agent.queuesAsks, UNFOLLOWED);
  const chat = await world.startChat();
  const review = await world.openPage(chat);
  const ask = 'Still there? [[say still here]]';
  const hold = world.hold();
  await chat.type(`[[run ${hold.command}]]`);
  await hold.started();
  await chat.working();
  await chat.stop();

  await review.leave(ask);

  await expect.poll(() => review.answers(ask)).toEqual(['still here']);
});

test('a stopped ask says No answer, and Ask again gets one', async ({ world }) => {
  test.skip(world.agent.queuesAsks, UNFOLLOWED);
  test.skip(world.agent.hidesPageTurns, 'its window doesn’t show a turn from the page, so it can’t be stopped there');
  const chat = await world.startChat();
  const review = await world.openPage(chat);
  const hold = world.hold();
  const ask = `Slow one? [[run ${hold.command}]] [[say finally]]`;
  await review.leave(ask);
  await hold.started();
  await chat.working();

  await chat.stop();

  await review.showThread(1);
  await expect(review.card).toContainText('No answer');
  hold.release();
  await review.card.getByRole('button', { name: 'Ask again' }).click();
  await expect.poll(() => review.answers(ask)).toEqual(['finally']);
});

test('a killed agent leaves the page not connected', async ({ world }) => {
  test.skip(world.agent.queuesAsks, UNFOLLOWED);
  const chat = await world.startChat();
  const review = await world.openPage(chat);
  const hold = world.hold();
  const ask = `Never answered. [[run ${hold.command}]]`;
  await review.leave(ask);
  await hold.started();

  process.kill(world.agent.turnsProcess?.(world.sandbox) ?? chat.pid(), 'SIGKILL');

  await expect(review.status).toHaveAccessibleName(/^Agent isn’t connected/);
  await review.showThread(1);
  await expect(review.card).toContainText('No answer');
});

test('an agent opened again on the same chat answers asks again', async ({ world }) => {
  const first = await world.startChat();
  const review = await world.openPage(first);
  const ask = 'Back? [[say back]]';
  await first.close();
  await expect(review.status).toHaveAccessibleName(world.statusOnceClosed);

  const again = await world.startChat(review.session);

  // Most agents tell fusen nothing until you send a message: site/content/agents.md says so.
  if (!world.agent.listensWhenReopened) {
    await expect(review.status).toHaveAccessibleName(/^Agent isn’t connected/);
    await again.type('[[say hello again]]');
  }
  await expect(review.status).toHaveAccessibleName(/^Agent is listening/);
  await review.leave(ask);
  await expect.poll(() => review.answers(ask)).toEqual(['back']);
});

test('after a stopped ask, the next ask is answered and the first says No answer', async ({ world }) => {
  test.skip(world.agent.queuesAsks, UNFOLLOWED);
  test.skip(world.agent.hidesPageTurns, 'its window doesn’t show a turn from the page, so it can’t be stopped there');
  const chat = await world.startChat();
  const review = await world.openPage(chat);
  const hold = world.hold();
  const first = `Slow one? [[run ${hold.command}]] [[say too late]]`;
  const second = 'Quick one? [[say quick]]';
  await review.leave(first);
  await hold.started();
  await chat.working();
  await chat.stop();

  await review.leave(second, { on: '#second' });

  await expect.poll(() => review.answers(second)).toEqual(['quick']);
  expect(await review.answers(first)).toEqual([]);
  await review.showThread(1);
  await expect(review.card).toContainText('No answer');
});

test('after stopping the very turn that opened the page, an ask is answered', async ({ world }) => {
  test.skip(world.agent.queuesAsks, UNFOLLOWED);
  const chat = await world.startChat();
  world.writePage('pricing');
  const ask = 'Opened it? [[say opened it]]';
  await chat.type(`[[run fusen open pricing.html > pricing.opened && ${world.hold().command}]]`);
  const review = world.reviewOf(await world.written('pricing.opened'));
  await chat.working();
  await chat.stop();
  await review.open();

  await review.leave(ask);

  await expect.poll(() => review.answers(ask)).toEqual(['opened it']);
});

test('an ask left during a typed turn that is then stopped is still answered', async ({ world }) => {
  test.skip(world.agent.queuesAsks, UNFOLLOWED);
  const chat = await world.startChat();
  const review = await world.openPage(chat);
  const ask = 'Queued? [[say got it]]';
  const hold = world.hold();
  await chat.type(`[[run ${hold.command}]]`);
  await hold.started();
  await chat.working();
  await review.leave(ask);
  await review.showThread(1);
  await expect(review.card).toContainText('Goes to the agent next');

  await chat.stop();

  await expect.poll(() => review.answers(ask)).toEqual(['got it']);
});

test('Ask again during a typed turn is answered after it', async ({ world }) => {
  test.skip(world.agent.queuesAsks, UNFOLLOWED);
  test.skip(world.agent.hidesPageTurns, 'its window doesn’t show a turn from the page, so it can’t be stopped there');
  const chat = await world.startChat();
  const review = await world.openPage(chat);
  const asked = world.hold();
  const typed = world.hold();
  const ask = `Again? [[run ${asked.command}]] [[say at last]]`;
  await review.leave(ask);
  await asked.started();
  await chat.working();
  await chat.stop();
  // Hermes would take what is typed any sooner for a part of the turn that it is still ending.
  await review.showThread(1);
  await expect(review.card).toContainText('No answer');
  asked.release();
  await chat.type(`[[run ${typed.command}]] [[say typed-done]]`);
  await chat.working();

  await review.card.getByRole('button', { name: 'Ask again' }).click();

  await expect(review.card).toContainText('Goes to the agent next');
  expect(await review.answers(ask)).toEqual([]);
  typed.release();
  await expect.poll(() => review.answers(ask)).toEqual(['at last']);
  await chat.says('typed-done');
});
