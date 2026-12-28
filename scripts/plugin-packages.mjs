// Makes the two packages that carry fusen's plugin under another name, from plugins/fusen:
//
// - plugins/hermes, which Hermes' plugin catalog reads from the repo. Its name can't be fusen: another plugin in the
//   catalog has that one, and Hermes names a plugin's folder after it. `fusen install hermes` writes to the folder
//   called fusen, and Hermes would delete those files when it updates a plugin there.
// - dist/pi-fusen, the npm package behind `pi install npm:pi-fusen`. Its package.json can't sit in a folder Hermes
//   reads, because Hermes then asks people to install Node packages.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { format, resolveConfig } from 'prettier';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PLUGIN = path.join(ROOT, 'plugins', 'fusen');
const MANIFEST = path.join(PLUGIN, 'plugin.json');
const out = process.argv[2] ?? ROOT;

async function make(folder, file, manifest) {
  fs.rmSync(folder, { recursive: true, force: true });
  for (const name of ['README.md', 'LICENSE', 'skills']) {
    fs.cpSync(path.join(PLUGIN, name), path.join(folder, name), { recursive: true });
  }
  const style = await resolveConfig(MANIFEST);
  const json = await format(JSON.stringify(manifest), { ...style, parser: 'json' });
  fs.writeFileSync(path.join(folder, file), json);
}

const { $schema, version, description, author, homepage, repository, license, keywords } = JSON.parse(
  fs.readFileSync(MANIFEST, 'utf8'),
);
const about = { version, description, author, homepage, license };

await make(path.join(out, 'plugins', 'hermes'), 'plugin.json', {
  $schema,
  name: 'fusen-comments',
  ...about,
  repository,
  keywords,
});
await make(path.join(out, 'dist', 'pi-fusen'), 'package.json', {
  name: 'pi-fusen',
  ...about,
  repository: { type: 'git', url: `git+${repository}.git` },
  // Pi's gallery lists the npm packages with this keyword.
  keywords: ['pi-package', ...keywords],
  pi: { skills: ['./skills'], video: new URL('video/agent-pi.mp4', homepage).href },
});
