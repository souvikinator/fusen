// Every agent and mode the cases run on, by the name of its Playwright project. README.md says what each field is for.
import { claude } from './claude.js';
import { claudeDesktop } from './claude-desktop.js';
import { codex } from './codex.js';
import { codexDesktop } from './codex-desktop.js';
import { hermesChat, hermesTui } from './hermes.js';
import { hermesDesktop } from './hermes-desktop.js';
import { omp } from './omp.js';
import { opencode, opencode2 } from './opencode.js';
import { pi } from './pi.js';

export const AGENTS = {
  'claude-terminal': claude,
  'claude-desktop': claudeDesktop,
  'codex-terminal': codex,
  'codex-desktop': codexDesktop,
  'opencode-terminal': opencode,
  'opencode2-terminal': opencode2,
  'pi-terminal': pi,
  'omp-terminal': omp,
  'hermes-chat': hermesChat,
  'hermes-tui': hermesTui,
  'hermes-desktop': hermesDesktop,
};
