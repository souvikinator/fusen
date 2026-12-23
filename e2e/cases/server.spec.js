import { expect, test } from '../lib/fixtures.js';

const UNFOLLOWED = 'fusen can’t follow its turns; the queue cases cover it';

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

  test('the first page an agent opens is listening', async ({ world }) => {
    const review = await world.openPage(await world.startChat());
    const ask = 'First one? [[say first one]]';

    await review.leave(ask);

    await expect.poll(() => review.answers(ask)).toEqual(['first one']);
  });

  test('two agents that need fusen at the same moment share one', async ({ world }) => {
    const [left, right] = [await world.startChat(), await world.startChat()];
    world.writePage('left');
    world.writePage('right');

    await Promise.all([
      left.type('[[run fusen open left.html > left.opened]] [[say left-open]]'),
      right.type('[[run fusen open right.html > right.opened]] [[say right-open]]'),
    ]);

    for (const name of ['left', 'right']) {
      const review = world.reviewOf(await world.written(`${name}.opened`));
      const ask = `Yours? [[say ${name} here]]`;
      await review.open();
      await expect(review.status).toHaveAccessibleName(/^Agent is listening/);
      await review.leave(ask);
      await expect.poll(() => review.answers(ask)).toEqual([`${name} here`]);
    }
    expect(world.sandbox.serversRunning()).toHaveLength(1);
  });

  test('a fusen that an agent started stops when told to, comes back with your next message, and outlives the agent', async ({
    world,
  }) => {
    test.skip(world.agent.queuesAsks, UNFOLLOWED);
    const chat = await world.startChat();
    const review = await world.openPage(chat);
    const ask = 'Up again? [[say up again]]';

    await world.sandbox.fusen(['stop']);
    expect(world.sandbox.serversRunning()).toEqual([]);
    await expect(review.status).toHaveAccessibleName('fusen isn’t running');

    const hold = world.hold();
    await chat.type(`[[run ${hold.command}]] [[say hello again]]`);
    await expect(review.status).toHaveAccessibleName(/^Agent is working/);
    hold.release();
    await expect(review.status).toHaveAccessibleName(/^Agent is listening/);
    await review.leave(ask);
    await expect.poll(() => review.answers(ask)).toEqual(['up again']);

    await chat.quit();
    await expect(review.status).toHaveAccessibleName(world.statusOnceQuit);
    expect(world.sandbox.serversRunning()).toHaveLength(1);
  });
});

test('after the server restarts during a turn, the turn ends and an ask is answered', async ({ world }) => {
  const chat = await world.startChat();
  const review = await world.openPage(chat);
  const hold = world.hold();
  const ask = 'Survived? [[say survived]]';
  await chat.type(`[[run ${hold.command}]] [[say typed-done]]`);
  await chat.working();
  // fusen only keeps a listener that reached it once, so the turn's own must be waiting before fusen stops.
  await expect.poll(world.sandbox.isListening).toBe(true);

  await world.sandbox.fusen(['stop']);
  await world.sandbox.serve();
  hold.release();

  await chat.says('typed-done');
  await expect(review.status).toHaveAccessibleName(/^Agent is listening/);
  await review.leave(ask);
  await expect.poll(() => review.answers(ask)).toEqual(['survived']);
});

test('fusen doctor reports the installed agent as fine', async ({ world }) => {
  test.skip(world.agent.queuesAsks, 'doctor also asks for the daemon, which only the terminal uses');
  const chat = await world.startChat();

  const report = await world.runIn(chat, 'fusen doctor');

  const { label } = world.agent;
  const aboutAgent = report.split('\n').filter((line) => line.includes(` ${label}: `));
  expect(aboutAgent).toContain(`ok  ${label}: installed`);
  expect(aboutAgent.filter((line) => !line.startsWith('ok '))).toEqual([]);
});

test('a page open while fusen is stopped says so, and recovers when it is back', async ({ world }) => {
  const review = await world.openPage(await world.startChat());
  const ask = 'Back again? [[say back again]]';
  await world.sandbox.fusen(['stop']);
  await expect(review.status).toHaveAccessibleName('fusen isn’t running');

  await world.sandbox.serve();

  await expect(review.status).toHaveAccessibleName(/^Agent is listening/);
  await review.leave(ask);
  await expect.poll(() => review.answers(ask)).toEqual(['back again']);
});

test('after fusen is stopped in the middle of an ask’s turn, the page and the agent recover', async ({ world }) => {
  const chat = await world.startChat();
  const review = await world.openPage(chat);
  const hold = world.hold();
  const ask = `Midway? [[run ${hold.command}]] [[say made it]]`;
  const next = 'And now? [[say still going]]';
  await review.leave(ask);
  await hold.started();
  // fusen only keeps a listener that reached it once, so the turn's own must be waiting before fusen stops.
  await expect.poll(world.sandbox.isListening).toBe(true);
  await world.sandbox.fusen(['stop']);
  await expect(review.status).toHaveAccessibleName('fusen isn’t running');

  await world.sandbox.serve();
  await expect(review.status).toHaveAccessibleName(/^Agent is (listening|working)/);
  hold.release();

  await expect.poll(() => review.answers(ask)).toEqual(['made it']);
  await review.leave(next, { on: '#second' });
  await expect.poll(() => review.answers(next)).toEqual(['still going']);
});
