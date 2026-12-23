import { expect, test } from '../lib/fixtures.js';

const UNFOLLOWED = 'fusen can’t follow its turns; the queue cases cover it';
const NO_HEADLESS = 'it always has a window';

test('a headless run of an open chat exits, and the window still gets the next ask', async ({ world }) => {
  test.skip(!world.agent.headless, NO_HEADLESS);
  const chat = await world.startChat();
  const review = await world.openPage(chat);
  const ask = 'Still the window? [[say still the window]]';
  const { openChatRefusal } = world.agent;

  const run = world.headless('[[say beside-done]]', review.session);

  if (openChatRefusal) {
    await expect(run).rejects.toThrow(openChatRefusal);
  } else {
    await expect(run).resolves.toContain('beside-done');
  }
  await expect(review.status).toHaveAccessibleName(/^Agent is listening/);
  await review.leave(ask);
  await expect.poll(() => review.answers(ask)).toEqual(['still the window']);
});

// Opens a closed chat again. An agent that only listens from its first message gets one.
async function reopen(world, session) {
  const chat = await world.startChat(session);
  if (!world.agent.listensWhenReopened) {
    await chat.type('[[say hello again]]');
  }
}

test('with two windows on one chat, an ask is answered once', async ({ world }) => {
  test.skip(world.agent.oneWindowPerChat, 'a chat can only be open in one window');
  const first = await world.startChat();
  const review = await world.openPage(first);
  const second = await world.startChat(review.session);
  const ask = 'How many? [[run echo ran >> runs.log]] [[say once]]';
  const next = 'And after? [[say after]]';

  await review.leave(ask);
  await expect.poll(() => review.answers(ask)).toContain('once');
  // By the time a later ask is answered and nobody works, a second delivery of the first would show.
  await review.leave(next, { on: '#second' });
  await expect.poll(() => review.answers(next)).toContain('after');

  await expect.poll(() => [first, second].some((chat) => chat.isWorking())).toBe(false);
  await expect(review.status).toHaveAccessibleName(/^Agent is listening/);
  expect([await review.answers(ask), await review.answers(next)]).toEqual([['once'], ['after']]);
  expect(world.read('runs.log')).toBe('ran');
});

test('closing the window during an answer leaves No answer and a page not connected', async ({ world }) => {
  test.skip(world.agent.queuesAsks, UNFOLLOWED);
  test.skip(world.agent.turnsSurviveClose, 'its turns go on after the window closes, and the answer still arrives');
  const chat = await world.startChat();
  const review = await world.openPage(chat);
  const hold = world.hold();
  const ask = `Closing. [[run ${hold.command}]] [[say never]]`;
  await review.leave(ask);
  await hold.started();

  await chat.close();

  await expect(review.status).toHaveAccessibleName(/^Agent isn’t connected/);
  await review.showThread(1);
  await expect(review.card).toContainText('No answer');
});

test('an answer goes on after the window closes, and so does the next ask', async ({ world }) => {
  test.skip(!world.agent.turnsSurviveClose, 'its turns end with the window');
  const chat = await world.startChat();
  const review = await world.openPage(chat);
  const hold = world.hold();
  const ask = `Closing. [[run ${hold.command}]] [[say still done]]`;
  const next = 'Anyone left? [[say the service]]';
  await review.leave(ask);
  await hold.started();

  await chat.close();
  hold.release();

  await expect.poll(() => review.answers(ask)).toEqual(['still done']);
  await review.leave(next, { on: '#second' });
  await expect.poll(() => review.answers(next)).toEqual(['the service']);
});

test('after quitting an idle chat, the page says whether the agent still listens', async ({ world }) => {
  const chat = await world.startChat();
  const review = await world.openPage(chat);

  await chat.quit();

  await expect(review.status).toHaveAccessibleName(world.statusOnceQuit);
});

test('Ask again while the window is closed is answered when the chat opens again', async ({ world }) => {
  test.skip(world.agent.queuesAsks, UNFOLLOWED);
  test.skip(world.agent.turnsSurviveClose, 'it answers without its window, so nothing waits for that');
  const chat = await world.startChat();
  const review = await world.openPage(chat);
  const hold = world.hold();
  const ask = `Closed? [[run ${hold.command}]] [[say after all]]`;
  await review.leave(ask);
  await hold.started();
  await chat.working();
  await chat.stop();
  await review.showThread(1);
  await expect(review.card).toContainText('No answer');
  hold.release();
  await chat.close();
  await expect(review.status).toHaveAccessibleName(/^Agent isn’t connected/);
  await review.showThread(1);
  await review.card.getByRole('button', { name: 'Ask again' }).click();
  await expect(review.card).toContainText('Waits for the agent');

  await reopen(world, review.session);

  await expect.poll(() => review.answers(ask)).toEqual(['after all']);
});

test('an ask left while the window is closed is answered when the chat opens again', async ({ world }) => {
  test.skip(world.agent.turnsSurviveClose, 'it answers without its window, so nothing waits for that');
  const chat = await world.startChat();
  const review = await world.openPage(chat);
  const ask = 'Anyone home? [[say home again]]';
  await chat.close();
  await expect(review.status).toHaveAccessibleName(/^Agent isn’t connected/);
  await review.leave(ask);
  await review.showThread(1);
  await expect(review.card).toContainText('Waits for the agent');

  await reopen(world, review.session);

  await expect.poll(() => review.answers(ask)).toEqual(['home again']);
});

test('quitting the agent while it works on an ask leaves No answer and a page not connected', async ({ world }) => {
  test.skip(world.agent.queuesAsks, UNFOLLOWED);
  test.skip(world.agent.turnsSurviveClose, 'its turns go on after you quit, and the answer still arrives');
  const chat = await world.startChat();
  const review = await world.openPage(chat);
  const hold = world.hold();
  const ask = `Quitting. [[run ${hold.command}]] [[say never]]`;
  await review.leave(ask);
  await hold.started();
  if (world.agent.stopsBeforeQuit) {
    await chat.stop();
  }

  await chat.quit();

  await expect(review.status).toHaveAccessibleName(/^Agent isn’t connected/);
  await review.showThread(1);
  await expect(review.card).toContainText('No answer');
});

test('an answer goes on after you quit, and then the page says whether the agent still listens', async ({ world }) => {
  test.skip(!world.agent.turnsSurviveClose, 'its turns end when you quit');
  const chat = await world.startChat();
  const review = await world.openPage(chat);
  const hold = world.hold();
  const ask = `Quitting. [[run ${hold.command}]] [[say done all the same]]`;
  await review.leave(ask);
  await hold.started();

  await chat.quit();
  hold.release();

  await expect.poll(() => review.answers(ask)).toEqual(['done all the same']);
  await expect(review.status).toHaveAccessibleName(world.statusOnceQuit);
});

test('an agent started outside its background service gets comments with your next message', async ({ world }) => {
  const { commandOutsideService } = world.agent;
  test.skip(!commandOutsideService, 'it has no background service that it can be started without');
  const chat = await world.startChat(undefined, commandOutsideService);
  world.writePage('pricing');
  const ask = 'Waiting? [[say with your message]]';
  await chat.type('[[run fusen open pricing.html > pricing.opened]] [[say is-open]]');
  const review = world.reviewOf(await world.written('pricing.opened'));
  await chat.says('is-open');
  await review.open();
  await expect(review.status).toHaveAccessibleName(/^Agent isn’t connected/);
  await review.leave(ask);
  await review.showThread(1);
  await expect(review.card).toContainText('Waits for the agent');

  await chat.type('[[run echo typed > typed.txt]]');

  await expect.poll(() => review.answers(ask)).toEqual(['with your message']);
  expect(await world.written('typed.txt')).toBe('typed');
});
