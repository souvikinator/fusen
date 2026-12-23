// Hermes as its desktop app runs it: in the gateway of the installed Hermes, which the app starts and talks to.
import { hermesAppChats } from '../lib/hermes-app.js';
import { hermes } from './hermes.js';

export const hermesDesktop = {
  ...hermes,
  column: 'Hermes desktop (its backend)',
  // The version these cases were written with. Much older ones ran the app's chats in another way.
  oldest: '1.0.8',
  chatsIn: hermesAppChats,
  command: () => ['hermes', 'gateway', 'ensure', '--json'],
  // A new chat is one more in the app's list: the old one stays open.
  newChatClosesTheOld: false,
  headless: undefined,
  // Quitting the app leaves the gateway running, unlike /quit in a terminal.
  traits: (env) => ({ ...hermes.traits(env), quitEndsTheChat: false }),
};
