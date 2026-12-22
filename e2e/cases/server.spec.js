import { expect, test } from '../lib/fixtures.js';

test('after the server restarts, an ask is answered', async ({ world }) => {
  const review = await world.openPage(await world.startChat());
  const ask = 'Still wired? [[say wired]]';

  await world.sandbox.fusen(['stop']);
  await world.sandbox.serve();

  await expect(review.status).toHaveAccessibleName(/^Agent is listening/);
  await review.leave(ask);
  await expect.poll(() => review.answers(ask)).toEqual(['wired']);
});

test.describe('on a machine where fusen is not running yet', () => {
  test.use({ serverRunning: false });

  test(
    'the first page an agent opens is listening',
    {
      annotation: {
        type: 'bug',
        description:
          'When fusen is not running yet, the page says Agent isn’t connected until you type again. The released build connects.',
      },
    },
    async ({ world }) => {
      await world.openPage(await world.startChat());
    },
  );
});

test('after the server restarts during a turn, the turn ends and an ask is answered', async ({ world }) => {
  const chat = await world.startChat();
  const review = await world.openPage(chat);
  const hold = world.hold();
  const ask = 'Survived? [[say survived]]';
  await chat.type(`[[run ${hold.command}]] [[say typed-done]]`);
  await chat.working();

  await world.sandbox.fusen(['stop']);
  await world.sandbox.serve();
  hold.release();

  await chat.says('typed-done');
  await expect(review.status).toHaveAccessibleName(/^Agent is listening/);
  await review.leave(ask);
  await expect.poll(() => review.answers(ask)).toEqual(['survived']);
});

test('fusen doctor reports the installed agent as fine', async ({ world }) => {
  const chat = await world.startChat();

  const report = await world.runIn(chat, 'fusen doctor');

  const { label } = world.agent;
  const aboutAgent = report.split('\n').filter((line) => line.includes(` ${label}: `));
  expect(aboutAgent).toContain(`ok  ${label}: installed`);
  expect(aboutAgent.filter((line) => !line.startsWith('ok '))).toEqual([]);
});
