import assert from 'node:assert/strict';
import { test } from 'node:test';
import { firstLine, parseMarkdown } from '../web/overlay/markdown.js';
import HOSTILE_ADDRESSES from './rules/hostile-links.json' with { type: 'json' };

const text = (value) => ({ type: 'text', text: value });
const inlineOf = (markdown) => parseMarkdown(markdown)[0].inline;

test('plain comments stay as they were, line breaks included', () => {
  assert.deepEqual(parseMarkdown('Make the chart p95.\nAnd add a legend.'), [
    { type: 'paragraph', inline: [text('Make the chart p95.'), { type: 'break' }, text('And add a legend.')] },
  ]);
  assert.deepEqual(
    parseMarkdown('one\n\ntwo').map((block) => block.type),
    ['paragraph', 'paragraph'],
  );
});

test('bold, italic, strikethrough and code', () => {
  assert.deepEqual(inlineOf('a **b** *c* _d_ ~~e~~ `f`'), [
    text('a '),
    { type: 'strong', inline: [text('b')] },
    text(' '),
    { type: 'em', inline: [text('c')] },
    text(' '),
    { type: 'em', inline: [text('d')] },
    text(' '),
    { type: 'del', inline: [text('e')] },
    text(' '),
    { type: 'code', text: 'f' },
  ]);
  assert.deepEqual(inlineOf('**bold with `code` in it**'), [
    { type: 'strong', inline: [text('bold with '), { type: 'code', text: 'code' }, text(' in it')] },
  ]);
});

test('snake_case, maths and stray symbols stay text', () => {
  for (const plain of ['use candidate_id and job_id', '2 * 3 * 4', 'a * b', 'price_in_usd_', '**not closed', '`open']) {
    assert.deepEqual(inlineOf(plain), [text(plain)], plain);
  }
  assert.deepEqual(inlineOf('\\*literal\\*'), [text('*literal*')]);
});

test('code spans keep what is inside them as it is', () => {
  assert.deepEqual(inlineOf('`**not bold** <b>`'), [{ type: 'code', text: '**not bold** <b>' }]);
});

test('links keep only http, https and mailto addresses', () => {
  assert.deepEqual(inlineOf('see [the report](https://example.com/r)'), [
    text('see '),
    { type: 'link', href: 'https://example.com/r', inline: [text('the report')] },
  ]);
  assert.deepEqual(inlineOf('[x](javascript:alert(1))'), [text('[x](javascript:alert(1))')]);
  assert.deepEqual(inlineOf('[x](data:text/html,hi)'), [text('[x](data:text/html,hi)')]);
  assert.deepEqual(inlineOf('mail [me](mailto:a@b.c)')[1].href, 'mailto:a@b.c');
});

function hrefsIn(value) {
  if (Array.isArray(value)) {
    return value.flatMap((item) => hrefsIn(item));
  }
  if (typeof value !== 'object' || value === null) {
    return [];
  }
  return [...(value.type === 'link' ? [value.href] : []), ...hrefsIn(Object.values(value))];
}

const SAFE_SCHEMES = new Set(['http:', 'https:', 'mailto:']);

test('no way of writing a link makes one to a hostile address', () => {
  const shapes = [
    (address) => `[x](${address})`,
    (address) => `[x](<${address}>)`,
    (address) => `[x]( ${address} "title")`,
    (address) => `<${address}>`,
    (address) => address,
    (address) => `**[x](${address})**`,
    (address) => `> - | [x](${address}) |\n\n| a |\n|---|\n| [x](${address}) |`,
  ];
  for (const address of HOSTILE_ADDRESSES) {
    for (const shape of shapes) {
      const written = shape(address);
      const hrefs = hrefsIn(parseMarkdown(written));
      for (const href of hrefs) {
        assert.ok(SAFE_SCHEMES.has(new URL(href).protocol), `${written} links to ${href}`);
      }
    }
  }
  assert.deepEqual(hrefsIn(parseMarkdown('[x](javascript:alert(1)) <data:text/html,x> vbscript:x')), []);
  assert.deepEqual(hrefsIn(parseMarkdown('[x](https://example.com/"onmouseover="alert(1))')), [
    'https://example.com/"onmouseover="alert(1',
  ]);
});

test('bare addresses become links, without the full stop after them', () => {
  assert.deepEqual(inlineOf('Logs: https://example.com/a?b=1.'), [
    text('Logs: '),
    { type: 'link', href: 'https://example.com/a?b=1', inline: [text('https://example.com/a?b=1')] },
    text('.'),
  ]);
  assert.deepEqual(inlineOf('<https://example.com>')[0].href, 'https://example.com');
});

test('markup in a comment is text, never HTML', () => {
  const nodes = parseMarkdown('<img src=x onerror=alert(1)> <script>alert(1)</script>');
  assert.deepEqual(nodes, [
    { type: 'paragraph', inline: [text('<img src=x onerror=alert(1)> <script>alert(1)</script>')] },
  ]);
});

test('headings, rules and quotes', () => {
  assert.deepEqual(parseMarkdown('## Where it goes ##\n---\n> a **quote**\n> two'), [
    { type: 'heading', inline: [text('Where it goes')] },
    { type: 'rule' },
    {
      type: 'quote',
      blocks: [
        {
          type: 'paragraph',
          inline: [text('a '), { type: 'strong', inline: [text('quote')] }, { type: 'break' }, text('two')],
        },
      ],
    },
  ]);
  assert.equal(parseMarkdown('#hashtag')[0].type, 'paragraph');
});

test('fenced code keeps its lines and spacing, closed or not', () => {
  assert.deepEqual(parseMarkdown('```go\nif x {\n    return\n}\n```\nafter'), [
    { type: 'code', lang: 'go', text: 'if x {\n    return\n}' },
    { type: 'paragraph', inline: [text('after')] },
  ]);
  assert.deepEqual(parseMarkdown('~~~\n**raw**'), [{ type: 'code', lang: '', text: '**raw**' }]);
});

test('lists: bullets, numbers with their start, nesting and loose items', () => {
  const [bullets] = parseMarkdown('- one\n- two\n  - nested\n- three');
  assert.equal(bullets.type, 'list');
  assert.equal(bullets.isOrdered, false);
  assert.equal(bullets.items.length, 3);
  assert.deepEqual(
    bullets.items[1].map((block) => block.type),
    ['paragraph', 'list'],
  );
  const [numbers] = parseMarkdown('3. a\n4. b\n\n5. c');
  assert.equal(numbers.isOrdered, true);
  assert.equal(numbers.start, 3);
  assert.equal(numbers.items.length, 3);
  assert.deepEqual(
    parseMarkdown('- a\n\n1. b').map((block) => block.isOrdered),
    [false, true],
  );
  assert.deepEqual(parseMarkdown('- item\ncarries on')[0].items[0][0].inline, [
    text('item'),
    { type: 'break' },
    text('carries on'),
  ]);
});

test('tables, with their alignment and short rows filled in', () => {
  const [table] = parseMarkdown('| Stage | Notes |\n|:---|---:|\n| Generated | 4,594 |\n| Opened |');
  assert.equal(table.type, 'table');
  assert.deepEqual(table.aligns, ['', 'right']);
  assert.deepEqual(table.head, [[text('Stage')], [text('Notes')]]);
  assert.deepEqual(table.rows, [
    [[text('Generated')], [text('4,594')]],
    [[text('Opened')], []],
  ]);
  assert.equal(parseMarkdown('a | b\n---')[0].type, 'paragraph');
});

test('deep nesting stops at a limit instead of running away', () => {
  const deep = `${'> '.repeat(40)}end`;
  assert.doesNotThrow(() => parseMarkdown(deep));
  assert.doesNotThrow(() => parseMarkdown(`${'*'.repeat(3000)}x`));
});

test('the one-line preview has the markdown taken out', () => {
  assert.equal(firstLine('## **Done**: added p95\nmore'), 'Done: added p95');
  assert.equal(firstLine('\n\n- `cache` the notes\n- second'), 'cache the notes');
  assert.equal(firstLine('```\nconst a = 1;\n```'), 'const a = 1;');
  assert.equal(firstLine('Message deleted'), 'Message deleted');
  assert.equal(firstLine(''), '');
});
