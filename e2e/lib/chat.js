// One chat with an agent in a terminal: what you type and what you see, the same for every agent.
import { expect } from '@playwright/test';
import { setTimeout as pause } from 'node:timers/promises';
import { isRunning } from './sandbox.js';

// Agents draw boxes and wrap lines, so text is looked for with both taken out.
const squash = (text) => text.replaceAll(/[\s│┃▌▐▏▕|]+/g, '');

export function chatIn(terminal, agent) {
  let typed = 0;
  const onScreen = (check, message) => expect.poll(() => check(terminal.screen()), { message }).toBe(true);
  const shows = (text) => onScreen((screen) => squash(screen).includes(squash(text)), `the prompt box shows ${text}`);

  const ready = () => onScreen(agent.isReady, 'the agent is at its prompt');
  const working = () => onScreen(agent.isWorking, 'the agent is working');

  // Enter goes only once the text is on the screen: agents take keys that arrive in one burst for a paste.
  const enter = async (text) => {
    terminal.type(text);
    await shows(text.slice(-12));
    // Not a wait for anything: Hermes takes an Enter right behind the text for a line of a paste, so it gets it as late
    // as a person would press it.
    await pause(agent.pauseBeforeEnter ?? 0);
    terminal.press('Enter');
  };
  // The number makes each message end like no other, so an earlier one on the screen is never taken for it. No `#`,
  // which oh-my-pi completes as a reference.
  const type = (text) => enter(`${text} (${++typed})`);
  const command = (name) => enter(name);

  const stop = async () => {
    terminal.press(agent.stopKey);
    if (agent.asksToStopAgain) {
      await onScreen(agent.asksToStopAgain, 'the agent asks for the stop key again');
      terminal.press(agent.stopKey);
    }
    await onScreen((screen) => !agent.isWorking(screen), 'the agent stopped');
  };
  // What the agent said, not the `[[say ...]]` you typed: there the text runs into the brackets.
  const says = (text) =>
    expect
      .poll(() => squash(terminal.log()).replaceAll(`${squash(text)}]]`, ''), { message: `the agent says ${text}` })
      .toContain(squash(text));
  const quit = async () => {
    await command(agent.quitCommand);
    await expect.poll(() => terminal.hasExited(), { message: 'the agent quit' }).toBe(true);
  };
  // An agent takes a moment to end after its window is gone. Until then oh-my-pi still holds the chat, and opening it
  // again would start another one.
  const close = async () => {
    const pid = terminal.pid();
    terminal.close();
    await expect.poll(() => isRunning(pid), { message: 'the agent ended' }).toBe(false);
  };
  const startNew = async () => {
    await command(agent.newChatCommand);
    await ready();
  };

  const compact = async () => {
    await command(agent.compactCommand);
    await onScreen(agent.hasCompacted, 'the chat is compacted');
    await ready();
  };

  return { ...terminal, ready, working, type, command, stop, says, quit, close, startNew, compact };
}
