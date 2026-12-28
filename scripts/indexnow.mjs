import fs from 'node:fs';
import { announce, changedPages } from './indexnow-lib.mjs';

const [before, after] = process.argv.slice(2).map((file) => fs.readFileSync(file, 'utf8'));
const pages = changedPages(before, after);
console.log(pages.length === 0 ? 'No page changed.' : `Changed:\n${pages.join('\n')}`);
if (pages.length > 0) {
  await announce(pages);
}
