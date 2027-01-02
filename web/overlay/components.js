import { html, useEffect, useMemo, useRef, useState } from '/_fusen/vendor/htm-preact.js';
import { quoteLabel } from './anchors.js';
import { bubbleTop } from './geometry.js';
import { Icon } from './icons.js';
import { parseMarkdown } from './markdown.js';
import { placeAt } from './util.js';

const COPIED_MS = 1500;

export const stopClick = (event) => event.stopPropagation();

export function useCopy(onFail) {
  const [status, setStatus] = useState('idle');
  const copy = async (text) => {
    let next = 'copied';
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      next = 'failed';
      onFail?.();
    }
    setStatus(next);
    setTimeout(() => setStatus('idle'), COPIED_MS);
  };
  return [status, copy];
}

const COPY_LOOK = {
  idle: { icon: Icon.copy, label: 'Copy code', text: '' },
  copied: { icon: Icon.check, label: 'Copied', text: 'Copied' },
  failed: { icon: Icon.close, label: 'Couldn’t copy', text: 'Couldn’t copy' },
};

function CodeBlock({ text }) {
  const [status, copy] = useCopy();
  const look = COPY_LOOK[status];
  const onCopy = (event) => {
    event.stopPropagation();
    void copy(text);
  };
  return html`
    <div class="mcode">
      <pre><code>${text}</code></pre>
      ${
        navigator.clipboard &&
        html`<button class="mcopy ${status}" data-tip=${status === 'idle' ? look.label : null} aria-label=${look.label}
          onClick=${onCopy}><${look.icon} />${look.text}</button>`
      }
    </div>
  `;
}

const INLINE_VIEWS = {
  text: (node) => node.text,
  break: () => html`<br />`,
  code: (node) => html`<code>${node.text}</code>`,
  strong: (node) => html`<strong>${inlineView(node.inline)}</strong>`,
  em: (node) => html`<em>${inlineView(node.inline)}</em>`,
  del: (node) => html`<del>${inlineView(node.inline)}</del>`,
  link: (node) =>
    html`<a href=${node.href} target="_blank" rel="noopener noreferrer" onClick=${stopClick}>${inlineView(node.inline)}</a>`,
};

function inlineView(nodes) {
  return nodes.map((node) => INLINE_VIEWS[node.type](node));
}

const isOneParagraph = (blocks) => blocks.length === 1 && blocks[0].type === 'paragraph';

const itemView = (blocks) =>
  html`<li>${isOneParagraph(blocks) ? inlineView(blocks[0].inline) : blocksView(blocks)}</li>`;

const cellView = (tag, align, cell) =>
  html`<${tag} style=${align ? `text-align:${align}` : null}>${inlineView(cell)}<//>`;

const rowView = (tag, aligns, row) => row.map((cell, index) => cellView(tag, aligns[index], cell));

const tableView = (block) => html`
  <div class="mtable">
    <table>
      <thead><tr>${rowView('th', block.aligns, block.head)}</tr></thead>
      <tbody>${block.rows.map((row) => html`<tr>${rowView('td', block.aligns, row)}</tr>`)}</tbody>
    </table>
  </div>
`;

const BLOCK_VIEWS = {
  paragraph: (block) => html`<p>${inlineView(block.inline)}</p>`,
  heading: (block) => html`<p class="h">${inlineView(block.inline)}</p>`,
  rule: () => html`<hr />`,
  code: (block) => html`<${CodeBlock} text=${block.text} />`,
  quote: (block) => html`<blockquote>${blocksView(block.blocks)}</blockquote>`,
  list: (block) =>
    block.isOrdered
      ? html`<ol start=${block.start}>${block.items.map((item) => itemView(item))}</ol>`
      : html`<ul>${block.items.map((item) => itemView(item))}</ul>`,
  table: tableView,
};

function blocksView(blocks) {
  return blocks.map((block) => BLOCK_VIEWS[block.type](block));
}

export function Markdown({ text }) {
  const blocks = useMemo(() => parseMarkdown(text), [text]);
  return blocksView(blocks);
}

// Text shows a message from fusen with its `commands` as code.
export const Text = ({ text }) =>
  text.split('`').map((part, index) => (index % 2 === 1 ? html`<code>${part}</code>` : part));

export const QuoteLine = ({ anchor }) => anchor?.quote && html`<div class="quote">${quoteLabel(anchor.quote)}</div>`;

export const Toggle = ({ isOn, label, isDisabled, onToggle }) => html`
  <button class="switch ${isOn ? 'on' : ''}" role="switch" aria-checked=${isOn} aria-label=${label}
    disabled=${isDisabled} onClick=${onToggle}><i /></button>
`;

export function SelectionBubble({ bubble, room, onComment }) {
  return html`
    <button class="bubble" style=${placeAt(bubble.x, bubbleTop(bubble, room))} onMouseDown=${(event) => event.preventDefault()}
      onClick=${(event) => {
        event.stopPropagation();
        onComment();
      }}>
      <${Icon.comment} /> Comment
    </button>
  `;
}

function rowToFocus(key, at, count) {
  switch (key) {
    case 'ArrowDown': {
      return (at + 1) % count;
    }
    case 'ArrowUp': {
      return (at - 1 + count) % count;
    }
    case 'Home': {
      return 0;
    }
    case 'End': {
      return count - 1;
    }
    default: {
      return -1;
    }
  }
}

const ROWS = '[role^=menuitem]';

export function onMenuKeys(event) {
  const items = [...event.currentTarget.querySelectorAll(ROWS)];
  const next = rowToFocus(event.key, items.indexOf(event.target), items.length);
  if (next < 0) {
    return;
  }
  event.preventDefault();
  items[next].focus();
}

export function useFocusFirstRow(menu, isWanted) {
  useEffect(() => {
    if (isWanted) {
      menu.current?.querySelector(ROWS)?.focus();
    }
  }, [menu, isWanted]);
}

export function useOneAtATime(work) {
  const running = useRef(null);
  const run = async () => {
    try {
      return await work();
    } finally {
      running.current = null;
    }
  };
  return () => {
    running.current ??= run();
    return running.current;
  };
}
