import { expect, test } from '../lib/fixtures.js';

const UNFOLLOWED = 'fusen can’t follow its turns; the queue cases cover it';
const NO_HOOK = 'this version runs no hook when a model call fails, so fusen never learns that the turn ended';

test('an ask left during a typed turn whose model call fails is still answered', async ({ world }) => {
  test.skip(world.agent.queuesAsks, UNFOLLOWED);
  test.skip(!world.reportsFailedTurns, NO_HOOK);
  const chat = await world.startChat();
  const review = await world.openPage(chat);
  const hold = world.hold();
  const outage = world.outage();
  const ask = 'Waiting? [[say waited]]';
  await chat.type(`[[run ${hold.command}]] ${outage.directive}`);
  await chat.working();
  await review.leave(ask);

  hold.release();

  await expect.poll(() => review.answers(ask)).toEqual(['waited']);
  await chat.says(outage.reason);
});

test('after a turn whose model call failed, a new ask is answered', async ({ world }) => {
  test.skip(world.agent.queuesAsks, UNFOLLOWED);
  test.skip(!world.reportsFailedTurns, NO_HOOK);
  const chat = await world.startChat();
  const review = await world.openPage(chat);
  const outage = world.outage();
  const ask = 'Recovered? [[say recovered]]';
  await chat.type(outage.directive);
  await chat.says(outage.reason);
  await expect(review.status).toHaveAccessibleName(/^Agent is listening/);
  outage.end();

  await review.leave(ask);

  await expect.poll(() => review.answers(ask)).toEqual(['recovered']);
});

test('an ask whose model call fails says No answer, and Ask again gets one', async ({ world }) => {
  test.skip(world.agent.queuesAsks, UNFOLLOWED);
  test.skip(!world.reportsFailedTurns, NO_HOOK);
  const chat = await world.startChat();
  const review = await world.openPage(chat);
  const outage = world.outage();
  const ask = `Broken? ${outage.directive} [[say mended]]`;
  await review.leave(ask);
  await review.showThread(1);
  await expect(review.card).toContainText('No answer');
  outage.end();

  await review.card.getByRole('button', { name: 'Ask again' }).click();

  await expect.poll(() => review.answers(ask)).toEqual(['mended']);
});

test('an ask the agent ends its turn on without replying says No answer', async ({ world }) => {
  test.skip(world.agent.queuesAsks, UNFOLLOWED);
  const chat = await world.startChat();
  const review = await world.openPage(chat);
  const ask = 'Noted? [[chat just noting]]';

  await review.leave(ask);

  await review.showThread(1);
  await expect(review.card).toContainText('No answer');
  expect(await review.answers(ask)).toEqual([]);
});

test('a late reply to an ask that says No answer clears the mark', async ({ world }) => {
  test.skip(world.agent.queuesAsks, UNFOLLOWED);
  const chat = await world.startChat();
  const review = await world.openPage(chat);
  const ask = 'Later? [[chat not now]]';
  await review.leave(ask);
  await review.showThread(1);
  await expect(review.card).toContainText('No answer');
  const { id } = await review.thread(ask);

  await world.runIn(chat, `fusen reply ${id} 'here at last'`);

  await expect(review.card).toContainText('here at last');
  await expect(review.card).not.toContainText('No answer');
  await expect(review.card.getByRole('button', { name: 'Ask again' })).toBeHidden();
});
