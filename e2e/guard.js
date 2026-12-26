// Runs once around all the tests. It builds the program one of them needs, and fails the run if the fusen part of your
// own agents' files changed. Nothing here should touch it: every test has a home folder of its own. These are all the
// files `fusen install` writes.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildLaterVersion } from './later-version.js';

const OWNED = [
  '.claude/skills/fusen/SKILL.md',
  '.config/opencode/plugins/fusen.js',
  '.hermes/plugins/fusen/__init__.py',
  '.hermes/plugins/fusen/plugin.yaml',
  '.hermes/skills/fusen/SKILL.md',
  '.omp/agent/extensions/fusen.ts',
  '.pi/agent/extensions/fusen.ts',
];
// fusen owns the part between its two marks.
const MARKED = ['.codex/AGENTS.md', '.config/opencode/AGENTS.md', '.omp/agent/AGENTS.md', '.pi/agent/AGENTS.md'];
// Agents save settings of their own in these while you work, so only the lines that name fusen count.
const SHARED = ['.claude/settings.json', '.codex/hooks.json', '.hermes/config.yaml'];

const between = (text) => text.slice(text.indexOf('<!-- fusen:begin'), text.lastIndexOf('fusen:end'));
const naming = (text) =>
  text
    .split('\n')
    .filter((line) => line.includes('fusen'))
    .join('\n');

const read = (files, part) =>
  files.map((name) => {
    const file = path.join(os.homedir(), name);
    return [file, fs.existsSync(file) ? part(fs.readFileSync(file, 'utf8')) : null];
  });

const snapshot = () => new Map([...read(OWNED, (text) => text), ...read(MARKED, between), ...read(SHARED, naming)]);

export default function guard() {
  buildLaterVersion();
  const before = snapshot();
  return () => {
    const changed = [...snapshot()].filter(([file, part]) => part !== before.get(file)).map(([file]) => file);
    if (changed.length > 0) {
      throw new Error(`fusen's part of your own agent files changed while the tests ran:\n${changed.join('\n')}`);
    }
  };
}
