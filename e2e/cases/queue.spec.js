// Agents whose turns fusen can't follow, only put asks in their own queue. site/content/codex.md says what you see then.
import { AGENTS } from '../agents/index.js';
import { expect, test } from '../lib/fixtures.js';

test.skip(({ agentName }) => !AGENTS[agentName].queuesAsks, 'fusen follows its turns, so the other cases cover this');

const LISTENING = /^Agent is listening/;
const NOT_CONNECTED = /^Agent isn’t connected/;

test('an ask during a typed turn is answered after it, and the page says listening', async ({ world }) => {
  const chat = await world.startChat();
  const review = await world.openPage(chat);
  const hold = world.hold();
  const ask = 'After you? [[run cat order.txt > seen.txt]] [[say after you]]';
  await chat.type(`[[run ${hold.command}; echo typed > order.txt]] [[say typed-done]]`);
  await hold.started();
  await chat.working();

  await review.leave(ask);

  await expect(review.status).toHaveAccessibleName(LISTENING);
  expect(await review.answers(ask)).toEqual([]);
  hold.release();
  await expect.poll(() => review.answers(ask)).toEqual(['after you']);
  await chat.says('typed-done');
  expect(world.read('seen.txt')).toBe('typed');
});

test('while the agent works on an ask, the page says listening, and the next ask is answered too', async ({
  world,
}) => {
  const chat = await world.startChat();
  const review = await world.openPage(chat);
  const hold = world.hold();
  const first = `First? [[run ${hold.command}]] [[say first done]]`;
  const second = 'Second? [[say second done]]';
  await review.leave(first);
  await hold.started();

  await review.leave(second, { on: '#second' });

  await expect(review.status).toHaveAccessibleName(LISTENING);
  hold.release();
  await expect.poll(() => review.answers(first)).toEqual(['first done']);
  await expect.poll(() => review.answers(second)).toEqual(['second done']);
});

test('after you stop a turn, asks wait until your next message is answered', async ({ world }) => {
  const chat = await world.startChat();
  const review = await world.openPage(chat);
  const hold = world.hold();
  const before = 'Asked before the stop? [[say before]]';
  const after = 'Asked after the stop? [[say after]]';
  await chat.type(`[[run ${hold.command}]]`);
  await hold.started();
  await review.leave(before);
  await chat.stop();
  await expect(review.status).toHaveAccessibleName(LISTENING);
  await review.leave(after, { on: '#second' });

  // By the time this one is answered, an ask that did not wait would have been.
  await chat.type('[[run fusen list > waiting.txt]] [[say typed-done]]');

  await expect.poll(() => review.answers(before)).toEqual(['before']);
  await expect.poll(() => review.answers(after)).toEqual(['after']);
  await chat.says('typed-done');
  const waiting = world.read('waiting.txt');
  expect(waiting).toContain('Asked before the stop?');
  expect(waiting).toContain('Asked after the stop?');
  expect(waiting).not.toContain('(answered)');
});

test('after you stop the turn on an ask, the next ask is answered after your next message', async ({ world }) => {
  const chat = await world.startChat();
  const review = await world.openPage(chat);
  const hold = world.hold();
  const stopped = `Stopped? [[run ${hold.command}]] [[say too late]]`;
  const next = 'And this? [[say this one]]';
  await review.leave(stopped);
  await hold.started();
  await chat.stop();
  await review.leave(next, { on: '#second' });

  await chat.type('[[say typed-done]]');

  await expect.poll(() => review.answers(next)).toEqual(['this one']);
  expect(await review.answers(stopped)).toEqual([]);
});

test('after a model call fails on a typed turn and on an ask, the next ask is answered', async ({ world }) => {
  const chat = await world.startChat();
  const review = await world.openPage(chat);
  const outage = world.outage();
  const broken = `Broken? ${outage.directive} [[say never]]`;
  const next = 'Mended? [[say mended]]';
  await chat.type(outage.directive);
  await chat.fails(outage.reason);
  await review.leave(broken);
  await chat.fails(outage.reason, 2);
  outage.end();

  await review.leave(next, { on: '#second' });

  await expect.poll(() => review.answers(next)).toEqual(['mended']);
  await expect(review.status).toHaveAccessibleName(LISTENING);
});

for (const [name, end] of [
  ['quitting', (chat) => chat.quit()],
  ['killing', (chat) => process.kill(chat.pid(), 'SIGKILL')],
]) {
  test(`after ${name} the app during a turn, the page is not connected until you send a message`, async ({ world }) => {
    const chat = await world.startChat();
    const review = await world.openPage(chat);
    const hold = world.hold();
    const ask = 'Still waiting? [[say not any more]]';
    await chat.type(`[[run ${hold.command}]]`);
    await hold.started();

    await end(chat);

    await expect(review.status).toHaveAccessibleName(NOT_CONNECTED);
    await review.leave(ask);
    const again = await world.startChat(review.session);
    await expect(review.status).toHaveAccessibleName(NOT_CONNECTED);
    await again.type('[[say hello again]]');
    await expect.poll(() => review.answers(ask)).toEqual(['not any more']);
    await expect(review.status).toHaveAccessibleName(LISTENING);
  });
}
