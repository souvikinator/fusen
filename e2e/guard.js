// Fails the run if the fusen part of your own agents' files changed. Nothing here should touch it: every test has a
// home folder of its own. These are all the files `fusen install` writes.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const OWNED = [
  '.claude/skills/fusen/SKILL.md',
  '.codex/skills/html-pages-reports-and-mockups-with-fusen/SKILL.md',
  '.config/opencode/plugins/fusen.js',
  '.config/opencode/skills/fusen/SKILL.md',
  '.hermes/plugins/fusen-bridge/__init__.py',
  '.hermes/plugins/fusen-bridge/plugin.yaml',
  '.hermes/skills/fusen/SKILL.md',
  '.omp/agent/extensions/fusen.ts',
  '.omp/agent/skills/fusen/SKILL.md',
  '.pi/agent/extensions/fusen.ts',
  '.pi/agent/skills/fusen/SKILL.md',
];
// Agents save settings of their own in these while you work, so only the lines that name fusen count.
const SHARED = ['.claude/settings.json', '.codex/hooks.json', '.hermes/config.yaml'];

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

const snapshot = () => new Map([...read(OWNED, (text) => text), ...read(SHARED, naming)]);

export default function guard() {
  const before = snapshot();
  return () => {
    const changed = [...snapshot()].filter(([file, part]) => part !== before.get(file)).map(([file]) => file);
    if (changed.length > 0) {
      throw new Error(`fusen's part of your own agent files changed while the tests ran:\n${changed.join('\n')}`);
    }
  };
}
