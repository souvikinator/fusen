// Builds a node tree, never HTML; links keep only http, https and mailto addresses.

const FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*([^\s`]*)[^`]*$/;
const HEADING = /^ {0,3}#{1,6}[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/;
const RULE = /^ {0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const QUOTE = /^ {0,3}>[ \t]?(.*)$/;
const ITEM = /^( {0,3})([-*+]|\d{1,9}[.)])([ \t]+)(.*)$/;
const TABLE_RULE = /^[ \t]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;
const SAFE_LINK = /^(?:https?:\/\/|mailto:)/i;
const WORD = /\w/;
const MAX_DEPTH = 6;

const indentOf = (line) => line.length - line.trimStart().length;
const isBlank = (line) => line.trim() === '';
const isNumbered = (marker) => /\d/.test(marker);

const wrapIn = (type) => (match, depth) => ({ type, inline: inlineOf(match[1], depth + 1) });

const linkTo = (href, match, label, depth) =>
  SAFE_LINK.test(href) ? { type: 'link', href, inline: inlineOf(label, depth + 1) } : { type: 'text', text: match[0] };

const INLINE = [
  { at: '\\', re: /\\([!-/:-@[-`{-~])/y, make: (match) => ({ type: 'text', text: match[1] }) },
  { at: '`', re: /(`{1,3})(?!`)([^\n]*?[^`\n])\1(?!`)/y, make: (match) => ({ type: 'code', text: match[2] }) },
  {
    at: '[',
    re: /\[([^\]\n]+)\]\([ \t]*<?([^)\s>]+)>?(?:[ \t]+"[^"\n]*")?[ \t]*\)/y,
    make: (match, depth) => linkTo(match[2], match, match[1], depth),
  },
  {
    at: '<',
    re: /<((?:https?:\/\/|mailto:)[^\s<>]+)>/y,
    make: (match) => ({ type: 'link', href: match[1], inline: [{ type: 'text', text: match[1] }] }),
  },
  {
    at: 'h',
    wordStart: true,
    re: /https?:\/\/[^\s<>]*[^\s<>.,;:!?'")\]*_~]/y,
    make: (match) => ({ type: 'link', href: match[0], inline: [{ type: 'text', text: match[0] }] }),
  },
  { at: '*', re: /\*\*(?=\S)([\s\S]*?\S)\*\*/y, make: wrapIn('strong') },
  { at: '_', wordStart: true, re: /__(?=\S)([\s\S]*?\S)__(?!\w)/y, make: wrapIn('strong') },
  { at: '~', re: /~~(?=\S)([\s\S]*?\S)~~/y, make: wrapIn('del') },
  { at: '*', re: /\*(?![\s*])([\s\S]*?[^\s*])\*(?!\*)/y, make: wrapIn('em') },
  { at: '_', wordStart: true, re: /_(?![\s_])([\s\S]*?[^\s_])_(?!\w)/y, make: wrapIn('em') },
];

function ruleAt(text, at, depth) {
  const isWordStart = at === 0 || !WORD.test(text[at - 1]);
  for (const rule of INLINE) {
    if (text[at] !== rule.at || (!isWordStart && rule.wordStart)) {
      continue;
    }
    rule.re.lastIndex = at;
    const match = rule.re.exec(text);
    if (match) {
      const end = rule.re.lastIndex;
      return { node: rule.make(match, depth), end };
    }
  }
  return null;
}

function pushText(out, text) {
  for (const [index, line] of text.split('\n').entries()) {
    if (index > 0) {
      out.push({ type: 'break' });
    }
    if (line !== '') {
      out.push({ type: 'text', text: line });
    }
  }
}

function inlineOf(text, depth = 0) {
  const out = [];
  let plain = '';
  let at = 0;
  while (at < text.length) {
    const found = depth < MAX_DEPTH ? ruleAt(text, at, depth) : null;
    if (found?.node.type === 'text') {
      plain += found.node.text;
      at = found.end;
    } else if (found) {
      pushText(out, plain);
      plain = '';
      out.push(found.node);
      at = found.end;
    } else {
      plain += text[at];
      at += 1;
    }
  }
  pushText(out, plain);
  return out;
}

function cellsOf(line) {
  let row = line.trim();
  if (row.startsWith('|')) {
    row = row.slice(1);
  }
  if (row.endsWith('|') && !row.endsWith('\\|')) {
    row = row.slice(0, -1);
  }
  return row.split(/(?<!\\)\|/).map((cell) => cell.trim().replaceAll('\\|', '|'));
}

function alignOf(cell) {
  const left = cell.startsWith(':');
  const right = cell.endsWith(':');
  if (left && right) {
    return 'center';
  }
  return right ? 'right' : '';
}

const isTableAt = (lines, at) =>
  lines[at].includes('|') &&
  TABLE_RULE.test(lines[at + 1] ?? '') &&
  cellsOf(lines[at]).length === cellsOf(lines[at + 1]).length;

const isBlockStart = (line) => [FENCE, HEADING, RULE, QUOTE, ITEM].some((pattern) => pattern.test(line));

function readFence(lines, at) {
  const open = FENCE.exec(lines[at]);
  if (!open) {
    return null;
  }
  const mark = open[1];
  const isClosing = (line) => {
    const fence = line.trim();
    return fence.length >= mark.length && fence === mark[0].repeat(fence.length);
  };
  let end = at + 1;
  while (end < lines.length && !isClosing(lines[end])) {
    end += 1;
  }
  return [{ type: 'code', lang: open[2], text: lines.slice(at + 1, end).join('\n') }, end + 1];
}

function readHeading(lines, at) {
  const heading = HEADING.exec(lines[at]);
  return heading && [{ type: 'heading', inline: inlineOf(heading[1]) }, at + 1];
}

const readRule = (lines, at) => RULE.test(lines[at]) && [{ type: 'rule' }, at + 1];

function readQuote(lines, at, depth) {
  if (depth >= MAX_DEPTH || !QUOTE.test(lines[at])) {
    return null;
  }
  const inner = [];
  let end = at;
  while (end < lines.length && QUOTE.test(lines[end])) {
    inner.push(QUOTE.exec(lines[end])[1]);
    end += 1;
  }
  return [{ type: 'quote', blocks: blocksOf(inner, depth + 1) }, end];
}

function itemLines(lines, at, item) {
  const base = item[1].length;
  const inner = base + item[2].length + item[3].length;
  const body = [item[4]];
  let end = at + 1;
  while (end < lines.length) {
    const line = lines[end];
    if (isBlank(line)) {
      const next = lines.slice(end).find((later) => !isBlank(later));
      if (next === undefined || indentOf(next) <= base) {
        break;
      }
      body.push('');
    } else if (indentOf(line) > base) {
      const dedent = Math.min(indentOf(line), inner);
      body.push(line.slice(dedent));
    } else if (isBlockStart(line)) {
      break;
    } else {
      body.push(line.trim());
    }
    end += 1;
  }
  return [body, end];
}

function readList(lines, at, depth) {
  const first = ITEM.exec(lines[at]);
  if (!first || depth >= MAX_DEPTH) {
    return null;
  }
  const isOrdered = isNumbered(first[2]);
  const items = [];
  let end = at;
  for (;;) {
    let next = end;
    while (next < lines.length && isBlank(lines[next])) {
      next += 1;
    }
    const item = ITEM.exec(lines[next] ?? '');
    if (!item || isNumbered(item[2]) !== isOrdered || item[1].length > first[1].length) {
      break;
    }
    const [body, after] = itemLines(lines, next, item);
    items.push(blocksOf(body, depth + 1));
    end = after;
  }
  return [{ type: 'list', isOrdered, start: isOrdered ? Number(first[2].slice(0, -1)) : 1, items }, end];
}

function readTable(lines, at) {
  if (!isTableAt(lines, at)) {
    return null;
  }
  const head = cellsOf(lines[at]);
  const rows = [];
  let end = at + 2;
  while (end < lines.length && lines[end].includes('|') && !isBlank(lines[end])) {
    const cells = cellsOf(lines[end]);
    rows.push(head.map((_, index) => inlineOf(cells[index] ?? '')));
    end += 1;
  }
  return [
    {
      type: 'table',
      aligns: cellsOf(lines[at + 1]).map((cell) => alignOf(cell)),
      head: head.map((cell) => inlineOf(cell)),
      rows,
    },
    end,
  ];
}

function readParagraph(lines, at) {
  const text = [lines[at].trim()];
  let end = at + 1;
  while (end < lines.length && !isBlank(lines[end]) && !isBlockStart(lines[end]) && !isTableAt(lines, end)) {
    text.push(lines[end].trim());
    end += 1;
  }
  return [{ type: 'paragraph', inline: inlineOf(text.join('\n')) }, end];
}

const BLOCKS = [readFence, readHeading, readRule, readQuote, readList, readTable];

function blockAt(lines, at, depth) {
  for (const reader of BLOCKS) {
    const read = reader(lines, at, depth);
    if (read) {
      return read;
    }
  }
  return readParagraph(lines, at);
}

function blocksOf(lines, depth) {
  const blocks = [];
  let at = 0;
  while (at < lines.length) {
    if (isBlank(lines[at])) {
      at += 1;
      continue;
    }
    const [block, next] = blockAt(lines, at, depth);
    blocks.push(block);
    at = next;
  }
  return blocks;
}

export const parseMarkdown = (text) => blocksOf(text.replaceAll(/\r\n?/g, '\n').split('\n'), 0);

function plainInline(nodes) {
  return nodes.map((node) => (node.inline ? plainInline(node.inline) : (node.text ?? '\n'))).join('');
}

const plainLines = (blocks) => blocks.map((block) => plainOf(block)).join('\n');

const PLAIN = {
  paragraph: (block) => plainInline(block.inline),
  heading: (block) => plainInline(block.inline),
  rule: () => '',
  code: (block) => block.text,
  quote: (block) => plainLines(block.blocks),
  list: (block) => block.items.map((item) => plainLines(item)).join('\n'),
  table: (block) =>
    [block.head, ...block.rows].map((row) => row.map((cell) => plainInline(cell)).join('  ')).join('\n'),
};

function plainOf(block) {
  return PLAIN[block.type](block);
}

export const firstLine = (text) =>
  parseMarkdown(text)
    .flatMap((block) => plainOf(block).split('\n'))
    .find((line) => line.trim() !== '')
    ?.trim() ?? '';
