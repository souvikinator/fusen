import { expect, test } from '../lib/fixtures.js';

test('two chats in one folder each answer their own page', async ({ world }) => {
  const first = await world.openPage(await world.startChat(), 'first');
  const second = await world.openPage(await world.startChat(), 'second');
  const whoAmI = (name) => `Who? [[run printenv ${world.agent.sessionVariable} > ${name}.who]] [[say ${name}]]`;

  await second.leave(whoAmI('second'));
  await expect.poll(() => second.answers(whoAmI('second'))).toEqual(['second']);
  await first.open();
  await first.leave(whoAmI('first'));
  await expect.poll(() => first.answers(whoAmI('first'))).toEqual(['first']);

  expect(first.session).not.toEqual(second.session);
  expect([world.read('first.who'), world.read('second.who')]).toEqual([first.session, second.session]);
});

test(
  'after starting a new chat in the window, the old page is still answered',
  {
    annotation: {
      type: 'bug',
      description:
        'After /clear the ask reaches the agent, but fusen refuses its reply, so no answer arrives. The released build answers.',
    },
  },
  async ({ world }) => {
    const chat = await world.startChat();
    const review = await world.openPage(chat);
    const ask = 'Old page? [[say still yes]]';
    await chat.startNew();

    await review.leave(ask);

    await expect.poll(() => review.answers(ask)).toEqual(['still yes']);
  },
);

test('a headless run that opens a page answers and exits', async ({ world }) => {
  world.writePage('headless');

  const said = await world.headless('[[run fusen open headless.html > headless.opened]] [[say headless-done]]');

  expect(said).toContain('headless-done');
  expect(world.sandbox.hooksRunning()).toBe('');
  const review = world.reviewOf(world.read('headless.opened'));
  await review.open();
  await expect(review.status).toHaveAccessibleName(/^Agent isn’t connected/);
});

test('a headless run of a chat with a page answers and exits', async ({ world }) => {
  const chat = await world.startChat();
  const review = await world.openPage(chat);
  await chat.quit();

  const said = await world.headless('[[say resumed-done]]', review.session);

  expect(said).toContain('resumed-done');
  expect(world.sandbox.hooksRunning()).toBe('');
  await expect(review.status).toHaveAccessibleName(/^Agent isn’t connected/);
});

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
