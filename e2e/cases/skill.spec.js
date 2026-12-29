import { expect, test } from '../lib/fixtures.js';

test('from its first message, the agent’s model knows when to open a page in fusen', async ({ world }) => {
  const { skillCue = 'Use whenever you produce an HTML file' } = world.agent;
  const chat = await world.startChat();

  await chat.type('[[say hello]]');
  await chat.says('hello');

  expect(world.modelWasTold(skillCue)).toBe(true);
});
