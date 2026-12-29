import { expect, test } from '../lib/fixtures.js';

const NO_HEADLESS = 'it always has a window';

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

test('after starting a new chat in the window, the old page is still answered', async ({ world }) => {
  test.skip(world.agent.newChatClosesTheOld, 'a new chat closes the old one, so its page isn’t connected');
  const chat = await world.startChat();
  const review = await world.openPage(chat);
  const ask = 'Old page? [[say still yes]]';
  await chat.startNew();

  await review.leave(ask);

  await expect.poll(() => review.answers(ask)).toEqual(['still yes']);
});

test('when a new chat closes the old one, the old page says it is not connected', async ({ world }) => {
  test.skip(!world.agent.newChatClosesTheOld, 'the old chat stays connected');
  const chat = await world.startChat();
  const review = await world.openPage(chat);

  await chat.startNew();

  await expect(review.status).toHaveAccessibleName(/^Agent isn’t connected/);
});

test('a new chat in the window takes the page over by opening it again', async ({ world }) => {
  const chat = await world.startChat();
  const before = await world.openPage(chat);
  await chat.startNew();

  const review = await world.openPage(chat);

  const ask = `New here? [[run printenv ${world.agent.sessionVariable} > answered.by]] [[say new here]]`;
  await review.leave(ask);
  await expect.poll(() => review.answers(ask)).toEqual(['new here']);
  expect(review.pageId).toBe(before.pageId);
  expect(review.session).not.toBe(before.session);
  expect(world.read('answered.by')).toBe(review.session);
});

test('a headless run that opens a page answers and exits', async ({ world }) => {
  test.skip(!world.agent.headless, NO_HEADLESS);
  world.writePage('headless');

  const said = await world.headless('[[run fusen open headless.html > headless.opened]] [[say headless-done]]');

  expect(said).toContain('headless-done');
  // A listener ends once it sees that its agent is gone, which can be a moment after it.
  await expect.poll(() => world.sandbox.hooksRunning()).toBe('');
  const review = world.reviewOf(world.read('headless.opened'));
  await review.open();
  await expect(review.status).toHaveAccessibleName(/^Agent isn’t connected/);
});

test('a headless run of a chat with a page answers and exits', async ({ world }) => {
  const { headless, turnsSurviveClose, openChatRefusal } = world.agent;
  test.skip(!headless, NO_HEADLESS);
  test.skip(turnsSurviveClose && Boolean(openChatRefusal), 'it keeps a quit chat open, and refuses to run an open one');
  const chat = await world.startChat();
  const review = await world.openPage(chat);
  await chat.quit();

  const said = await world.headless('[[say resumed-done]]', review.session);

  expect(said).toContain('resumed-done');
  // A service that keeps the chat keeps its listener too.
  if (!turnsSurviveClose || world.agent.quitEndsTheChat) {
    await expect.poll(() => world.sandbox.hooksRunning()).toBe('');
  }
  await expect(review.status).toHaveAccessibleName(world.statusOnceQuit);
});

test('two pages of one chat are each answered on their own page', async ({ world }) => {
  const chat = await world.startChat();
  const first = await world.openPage(chat, 'first');
  const second = await world.openPage(chat, 'second');
  const onSecond = 'On the second? [[say second here]]';
  const onFirst = 'On the first? [[say first here]]';

  await second.leave(onSecond);
  await expect.poll(() => second.answers(onSecond)).toEqual(['second here']);
  await first.open();
  await first.leave(onFirst);

  await expect.poll(() => first.answers(onFirst)).toEqual(['first here']);
  const threads = await Promise.all([first.threads(), second.threads()]);
  expect(threads.map((each) => each.map((thread) => thread.body))).toEqual([[onFirst], [onSecond]]);
});

test('a second chat that opens a page takes it over', async ({ world }) => {
  const first = await world.startChat();
  await world.openPage(first);
  const second = await world.startChat();
  const review = await world.openPage(second);
  const ask = `Whose? [[run printenv ${world.agent.sessionVariable} > answered.by]] [[say mine now]]`;

  await review.leave(ask);

  await expect.poll(() => review.answers(ask)).toEqual(['mine now']);
  expect(world.read('answered.by')).toBe(review.session);
  const { id } = await review.thread(ask);
  const refused = await world.runIn(first, `fusen reply ${id} 'from the first'`);
  expect(refused).toContain("This session didn't open this thread's page, so the reply wasn't posted.");
  expect(await review.answers(ask)).toEqual(['mine now']);
});

test('after a second chat took a page over, the first chat types again and the page stays', async ({ world }) => {
  const first = await world.startChat();
  await world.openPage(first);
  const review = await world.openPage(await world.startChat());
  const ask = `Still yours? [[run printenv ${world.agent.sessionVariable} > answered.by]] [[say still mine]]`;

  await first.type('[[say first-typed]]');
  await first.says('first-typed');
  await review.leave(ask);

  await expect.poll(() => review.answers(ask)).toEqual(['still mine']);
  expect(world.read('answered.by')).toBe(review.session);
});

test('fusen list in a chat shows its page and open thread, and no other chat’s page', async ({ world }) => {
  const chat = await world.startChat();
  const review = await world.openPage(chat);
  const ask = 'Listed? [[say listed]]';
  await review.leave(ask);
  await expect.poll(() => review.answers(ask)).toEqual(['listed']);
  const { id } = await review.thread(ask);
  const other = await world.openPage(await world.startChat(), 'other');

  const listed = await world.runIn(chat, 'fusen list');

  expect(listed).toContain(`${review.pageId}  pricing.html`);
  expect(listed).toContain(`${id} (answered) Listed?`);
  expect(listed).toContain("Showing this session's pages.");
  expect(listed).not.toContain(other.pageId);
});

test('fusen comments in a chat gives every comment on its page, and none of another chat’s', async ({ world }) => {
  const chat = await world.startChat();
  const review = await world.openPage(chat);
  const ask = 'In full? [[say here it is]]';
  await review.leave(ask);
  await expect.poll(() => review.answers(ask)).toEqual(['here it is']);
  const { id } = await review.thread(ask);
  const other = await world.openPage(await world.startChat(), 'other');

  const comments = await world.runIn(chat, 'fusen comments');

  expect(comments).toContain(`[${id}] Thread on `);
  expect(comments).toContain(`  user, to the agent:\n  | ${ask}\n  agent:\n  | here it is\n`);
  expect(comments).not.toContain(other.pageId);
});

test('after compacting the chat, an ask is answered', async ({ world }) => {
  const chat = await world.startChat();
  // Hermes only compacts a chat that is longer than the summary.
  await chat.type('[[run seq 3000]] [[say counted]]');
  await chat.says('counted');
  const review = await world.openPage(chat);
  const ask = 'Remember me? [[say I do]]';
  await chat.ready();
  await chat.compact();

  await review.leave(ask);

  await expect.poll(() => review.answers(ask)).toEqual(['I do']);
});
