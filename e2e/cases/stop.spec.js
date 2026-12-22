import { expect, test } from '../lib/fixtures.js';

test('after a stopped typed turn, an ask is still answered', async ({ world }) => {
  const chat = await world.startChat();
  const review = await world.openPage(chat);
  const ask = 'Still there? [[say still here]]';
  await chat.type(`[[run ${world.hold().command}]]`);
  await chat.working();
  await chat.stop();

  await review.leave(ask);

  await expect.poll(() => review.answers(ask)).toEqual(['still here']);
});

test('a stopped ask says No answer, and Ask again gets one', async ({ world }) => {
  const chat = await world.startChat();
  const review = await world.openPage(chat);
  const hold = world.hold();
  const ask = `Slow one? [[run ${hold.command}]] [[say finally]]`;
  await review.leave(ask);
  await chat.working();

  await chat.stop();

  await review.showThread(1);
  await expect(review.card).toContainText('No answer');
  hold.release();
  await review.card.getByRole('button', { name: 'Ask again' }).click();
  await expect.poll(() => review.answers(ask)).toEqual(['finally']);
});

test('a killed agent leaves the page not connected', async ({ world }) => {
  const chat = await world.startChat();
  const review = await world.openPage(chat);
  const ask = `Never answered. [[run ${world.hold().command}]]`;
  await review.leave(ask);
  await chat.working();

  process.kill(chat.pid(), 'SIGKILL');

  await expect(review.status).toHaveAccessibleName(/^Agent isn’t connected/);
  await review.showThread(1);
  await expect(review.card).toContainText('No answer');
});

test('an agent restarted on the same chat listens before anything is typed', async ({ world }) => {
  const first = await world.startChat();
  const review = await world.openPage(first);
  const ask = 'Back? [[say back]]';
  first.close();
  await expect(review.status).toHaveAccessibleName(/^Agent isn’t connected/);

  await world.startChat(review.session);

  await expect(review.status).toHaveAccessibleName(/^Agent is listening/);
  await review.leave(ask);
  await expect.poll(() => review.answers(ask)).toEqual(['back']);
});
