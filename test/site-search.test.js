import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const CONTENT = fileURLToPath(new URL('../site/content', import.meta.url));
// What a search result shows before it cuts the rest off.
const TITLE_ROOM = 60;
const DESCRIPTION_ROOM = 155;

const plain = (value) => (value.startsWith('"') ? JSON.parse(value) : value);

function frontMatterOf(name) {
  const [, lines] = fs.readFileSync(path.join(CONTENT, name), 'utf8').split('---\n', 2);
  const pairs = lines
    .trim()
    .split('\n')
    .map((line) => {
      const colon = line.indexOf(': ');
      return [line.slice(0, colon), plain(line.slice(colon + 2))];
    });
  return Object.fromEntries(pairs);
}

// The title as site/layouts/partials/head.html writes it: the home page's says fusen itself.
function titleOf(name, { title, searchTitle = title }) {
  return name === '_index.md' ? searchTitle : `${searchTitle} · fusen`;
}

const pages = fs
  .readdirSync(CONTENT)
  .filter((name) => name.endsWith('.md'))
  .map((name) => {
    const frontMatter = frontMatterOf(name);
    return { name, title: titleOf(name, frontMatter), description: frontMatter.description };
  });

test('every page of the site has a title and a description that fit in a search result', () => {
  for (const { name, title, description } of pages) {
    assert.ok(title.length <= TITLE_ROOM, `${name}: the title is ${title.length} characters`);
    assert.ok(description, `${name} has no description`);
    assert.ok(description.length <= DESCRIPTION_ROOM, `${name}: the description is ${description.length} characters`);
  }
});

test('no two pages of the site share a title or a description', () => {
  for (const key of ['title', 'description']) {
    const values = pages.map((page) => page[key]);
    assert.deepEqual(
      values.filter((value, index) => values.indexOf(value) !== index),
      [],
      key,
    );
  }
});
