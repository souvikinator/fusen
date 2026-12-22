import { html, useEffect, useMemo, useRef, useState } from '/_fusen/vendor/htm-preact.js';
import { request, SITE } from './api.js';
import { Icon, Logo } from './icons.js';
import {
  folderName,
  listPages,
  neighbourOf,
  newCount,
  onlinePlaces,
  PAGE_VIEWS,
  selectedIn,
  stepFrom,
  tileColor,
  whenLabel,
} from './pages.js';
import { readSeen, useStoredChoice } from './storage.js';
import { placeTitle, plural } from './util.js';

const VIEW_KEY = 'fusen:pages-view';
const GAP = 12;
const MOD = /Mac|iPhone|iPad/.test(navigator.userAgent) ? '⌘' : 'Ctrl';
const REMOVE_KEY = `${MOD}⌫`;
const NOTHING_FOLDED = [];

const AGENT_STATE = { listening: 'Listening', working: 'Working', offline: 'Not listening' };
const AGENT_DOING = { listening: 'is listening', working: 'is working', offline: 'isn’t listening' };

const FILTER_LABELS = { all: 'All', needs: 'Needs you', shared: 'Shared' };
const VIEW_OPTIONS = [
  { id: 'recent', label: 'Recent', icon: Icon.clock },
  { id: 'projects', label: 'Projects', icon: Icon.folder },
];

const EMPTY = {
  all: ['No pages yet', 'Pages your agents open with fusen show up here.'],
  needs: ['Nothing needs you right now', 'New replies and comments, and questions with no answer, show up here.'],
  shared: ['Nothing shared', 'Pages you share from the bar show up here.'],
};

const rowId = (id) => `pages-row-${id}`;
const fileName = (file) => file.split(/[/\\]/).at(-1);
const agentTip = (agent) => `${agent.label || 'Agent'} ${AGENT_DOING[agent.state]}`;

function removeNote(item, isHere) {
  const online = onlinePlaces(item);
  if (online.length > 0) {
    return `It’s published on ${online.map((name) => placeTitle(name)).join(' and ')}. Take it down from Share first.`;
  }
  const goes = item.live.includes('wifi') ? 'Its comments and wifi link go too' : 'Its comments go too';
  return isHere ? `${goes}, and this tab shows it’s gone.` : `${goes}. The file stays where it is.`;
}

const isStuck = (ask) => ask.isBusy || ask.isBlocked;

const withNews = (pages) => pages.map((page) => ({ ...page, fresh: newCount(page.heard, readSeen(page.id)) }));

const Dot = ({ state }) => html`<span class="dot ${state}" />`;

const Tile = ({ folder }) =>
  html`<span class="tile" style=${`--tile:${tileColor(folder)}`} aria-hidden="true">${folderName(folder).slice(0, 1).toUpperCase()}</span>`;

const Fact = ({ name, text, children }) =>
  html`<span class=${name} role="img" aria-label=${text} data-tip=${text}>${children}</span>`;

function Facts({ item, hasAgent }) {
  return html`
    <span class="facts">
      ${item.fresh > 0 && html`<span class="new">${item.fresh} new</span>`}
      ${item.unanswered > 0 && html`<span class="label">No answer</span>`}
      ${item.open > 0 && html`<${Fact} name="cm" text=${plural(item.open, 'open comment')}><${Icon.comment} />${item.open}<//>`}
      ${item.live.length > 0 && html`<${Fact} name="live" text=${`Shared: ${item.live.map((name) => placeTitle(name)).join(', ')}`}><${Icon.share} /><//>`}
      ${hasAgent && html`<${Fact} name="agent" text=${agentTip(item.agent)}><${Dot} state=${item.agent.state} /><//>`}
    </span>
  `;
}

function AskRow({ item, isFlat, isHere, ask, actions }) {
  return html`
    <div class="item asking ${isFlat ? 'flat' : ''}" id=${rowId(item.id)} data-id=${item.id} role="option" aria-selected="true">
      ${!isFlat && html`<span class="tile warn"><${Icon.trash} /></span>`}
      <span class="text">
        <span class="tt">Remove “${item.title}”?</span>
        <span class="sub ${ask.error ? 'bad' : ''}">${ask.error || removeNote(item, isHere)}</span>
      </span>
      <span class="ask">
        <button class="no" disabled=${ask.isBusy} onClick=${actions.cancel}>Cancel</button>
        <button class="yes" disabled=${isStuck(ask)} onClick=${actions.confirm}>Remove</button>
      </span>
    </div>
  `;
}

function PageRow({ item, isFlat, isHere, isSelected, isLeaving, now, actions }) {
  const when = whenLabel(item.activeAt, now);
  const where = isFlat ? when : `${folderName(item.folder)}, ${when}`;
  const onAnimationEnd = (event) => {
    if (event.target === event.currentTarget) {
      actions.left(item.id);
    }
  };
  const onBin = (event) => {
    event.stopPropagation();
    actions.ask(item.id);
  };
  return html`
    <div class="item ${isFlat ? 'flat' : ''} ${isSelected ? 'sel' : ''} ${isLeaving ? 'leaving' : ''}" id=${rowId(item.id)}
      data-id=${item.id} role="option" aria-selected=${isSelected} onMouseMove=${() => actions.point(item.id)}
      onClick=${() => actions.pick(item.id)} onAnimationEnd=${onAnimationEnd}>
      ${!isFlat && html`<${Tile} folder=${item.folder} />`}
      <span class="text">
        <span class="tt">${item.title}</span>
        <span class="sub">${isHere ? html`<b>You’re here</b>` : where}<span class="file"
            >${fileName(item.file)}</span
          ></span
        >
      </span>
      <${Facts} item=${item} hasAgent=${!isFlat} />
      <button class="bin" tabindex="-1" data-tip=${`Remove (${REMOVE_KEY})`} aria-label="Remove from fusen" onClick=${onBin}>
        <${Icon.trash} />
      </button>
    </div>
  `;
}

function Row({ item, isFlat, view }) {
  const { hereId, selected, ask, leaving, now, actions } = view;
  const isHere = item.id === hereId;
  return ask?.id === item.id
    ? html`<${AskRow} item=${item} isFlat=${isFlat} isHere=${isHere} ask=${ask} actions=${actions} />`
    : html`<${PageRow} item=${item} isFlat=${isFlat} isHere=${isHere} isSelected=${item.id === selected}
        isLeaving=${item.id === leaving} now=${now} actions=${actions} />`;
}

function ProjectBlock({ block, view }) {
  return html`
    <div role="group" aria-label=${block.label}>
      <button class="pgroup ${block.isFolded ? 'folded' : ''}" aria-expanded=${!block.isFolded}
        onClick=${() => view.actions.fold(block.folder)}>
        <span class="chev"><${Icon.right} /></span>
        <${Tile} folder=${block.folder} />
        <span>${block.label}</span>
        <span class="path">${block.folder}</span>
        <span class="count">${plural(block.items.length, 'page')}</span>
        <span class="state"><${Dot} state=${block.state} />${AGENT_STATE[block.state]}</span>
      </button>
      <div class="pgroup-rows" inert=${block.isFolded}>
        <div>${block.items.map((item) => html`<${Row} key=${item.id} item=${item} isFlat=${true} view=${view} />`)}</div>
      </div>
    </div>
  `;
}

const RecentBlock = ({ block, view }) => html`
  <div role="group" aria-label=${block.label}>
    <div class="sec" aria-hidden="true">${block.label}</div>
    ${block.items.map((item) => html`<${Row} key=${item.id} item=${item} isFlat=${false} view=${view} />`)}
  </div>
`;

function Empty({ query, filter }) {
  const words = query.trim();
  const [title, text] = words
    ? [`No pages match “${words}”`, 'Search looks at titles, file names and project folders.']
    : EMPTY[filter];
  return html`<div class="none"><b>${title}</b>${text}</div>`;
}

const Segmented = ({ label, options, value, onPick }) => html`
  <div class="seg" role="group" aria-label=${label}>
    ${options.map(
      (
        option,
      ) => html`<button key=${option.id} class=${option.id === value ? 'on' : ''} aria-pressed=${option.id === value}
        onClick=${() => onPick(option.id)}>${option.icon && html`<${option.icon} />`}${option.label}${
          option.count !== undefined && html`<span class="n">${option.count}</span>`
        }</button>`,
    )}
  </div>
`;

const Key = ({ text }) => html`<kbd>${text}</kbd>`;

function openLabel(selected, { hereId, isPage }) {
  if (selected === hereId) {
    return 'Back to this page';
  }
  return isPage ? 'Open' : 'Open in a new tab';
}

function Keys({ view, query }) {
  const { selected, ask, actions } = view;
  if (ask) {
    return html`
      <button class="act" disabled=${isStuck(ask)} onClick=${actions.confirm}><${Key} text="↵" />Remove</button>
      <button class="act" disabled=${ask.isBusy} onClick=${actions.cancel}><${Key} text="esc" />Cancel</button>
    `;
  }
  return html`
    ${selected && html`<button class="act" onClick=${() => actions.pick(selected)}><${Key} text="↵" />${openLabel(selected, view)}</button>`}
    ${selected && html`<button class="act" onClick=${() => actions.ask(selected)}><${Key} text=${REMOVE_KEY} />Remove</button>`}
    ${(query || !view.isPage) && html`<button class="act" onClick=${actions.escape}><${Key} text="esc" />${query ? 'Clear search' : 'Close'}</button>`}
  `;
}

function Brand({ version }) {
  const name = html`<${Logo} /><b>fusen</b>${version && html`<span class="v">${version}</span>`}`;
  if (!SITE) {
    return html`<span class="brand">${name}</span>`;
  }
  const label = `${version ? `fusen ${version}` : 'fusen'}, website (opens in a new tab)`;
  return html`<a class="brand" href=${SITE} target="_blank" rel="noopener" aria-label=${label}>${name}</a>`;
}

function Footer({ view, query, version }) {
  return html`<div class="foot"><${Keys} view=${view} query=${query} /><${Brand} version=${version} /></div>`;
}

function usePageList(pages, hereId) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [view, setView] = useStoredChoice(VIEW_KEY, PAGE_VIEWS);
  const [folded, setFolded] = useState(NOTHING_FOLDED);
  const [wanted, setWanted] = useState('');
  const { items, now } = useMemo(() => ({ items: withNews(pages), now: Date.now() }), [pages]);
  const layout = useMemo(
    () => listPages(items, { hereId, query, filter, view, folded, now }),
    [items, hereId, query, filter, view, folded, now],
  );
  return {
    query,
    filter,
    view,
    items,
    now,
    layout,
    selected: selectedIn(layout.order, wanted, hereId),
    setQuery,
    setFilter,
    setView,
    setFolded,
    setWanted,
  };
}

function reveal(rows, order, id) {
  if (id === order[0]) {
    rows.scrollTop = 0;
    return;
  }
  rows.querySelector(`[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'nearest' });
}

function usePageRemoval({ items, order, select }) {
  const [ask, setAsk] = useState(null);
  const [leaving, setLeaving] = useState('');
  const confirm = async () => {
    if (ask === null || isStuck(ask)) {
      return;
    }
    const { id } = ask;
    setAsk({ ...ask, error: '', isBusy: true });
    try {
      await request('DELETE', `/api/pages/${id}`);
    } catch (error) {
      setAsk({ ...ask, error: `Couldn’t remove it: ${error.message}` });
      return;
    }
    setAsk(null);
    select(neighbourOf(order, id));
    setLeaving(id);
  };
  const start = (id) => {
    if (ask?.isBusy) {
      return;
    }
    select(id);
    const item = items.find((page) => page.id === id);
    setAsk({ id, error: '', isBusy: false, isBlocked: onlinePlaces(item).length > 0 });
  };
  const cancel = () => setAsk((current) => (current?.isBusy ? current : null));
  return { ask, leaving, start, cancel, confirm };
}

function usePaletteActions({ list, removal, rows, select, hereId, onOpen, onClose, onRemoved }) {
  const { query, layout, selected, items } = list;
  const { ask } = removal;
  const open = (id) => {
    const item = items.find((page) => page.id === id);
    onClose?.();
    if (!item || id === hereId) {
      return;
    }
    onOpen(item);
  };
  const restart = (run) => (value) => {
    removal.cancel();
    run(value);
    list.setWanted('');
    rows.current.scrollTop = 0;
  };
  return {
    point: (id) => {
      if (ask !== null || id === selected) {
        return;
      }
      list.setWanted(id);
    },
    pick: (id) => {
      if (ask === null) {
        open(id);
      } else if (ask.id !== id) {
        removal.cancel();
      }
    },
    move: (step) => select(stepFrom(layout.order, selected, step)),
    escape: () => {
      if (ask !== null) {
        removal.cancel();
      } else if (query) {
        restart(list.setQuery)('');
      } else {
        onClose?.();
      }
    },
    search: restart(list.setQuery),
    filter: restart(list.setFilter),
    view: restart(list.setView),
    fold: (folder) => {
      removal.cancel();
      list.setFolded((current) =>
        current.includes(folder) ? current.filter((each) => each !== folder) : [...current, folder],
      );
    },
    ask: removal.start,
    cancel: removal.cancel,
    confirm: () => void removal.confirm(),
    left: onRemoved,
  };
}

const isRemoveKey = (event) => (event.metaKey || event.ctrlKey) && event.key === 'Backspace';

function askKeyAction(key, actions) {
  if (key === 'Enter') {
    return actions.confirm;
  }
  return ['Escape', 'ArrowUp', 'ArrowDown'].includes(key) ? actions.cancel : null;
}

function keyAction(event, { ask, selected, isInSearch, actions }) {
  if (isRemoveKey(event)) {
    return selected ? () => actions.ask(selected) : null;
  }
  if (ask !== null) {
    return askKeyAction(event.key, actions);
  }
  switch (event.key) {
    case 'ArrowDown': {
      return () => actions.move(1);
    }
    case 'ArrowUp': {
      return () => actions.move(-1);
    }
    case 'Enter': {
      return isInSearch && selected ? () => actions.pick(selected) : null;
    }
    case 'Escape': {
      return actions.escape;
    }
    default: {
      return null;
    }
  }
}

export function PagesPalette({ overview, hereId, room, isPage = false, onOpen, onClose, onRemoved }) {
  const input = useRef();
  const rows = useRef();
  const list = usePageList(overview.pages, hereId);
  const select = (id) => {
    list.setWanted(id);
    reveal(rows.current, list.layout.order, id);
  };
  const removal = usePageRemoval({ items: list.items, order: list.layout.order, select });
  const actions = usePaletteActions({ list, removal, rows, select, hereId, onOpen, onClose, onRemoved });
  const { query, filter, layout, selected } = list;
  const view = { hereId, isPage, selected, ask: removal.ask, leaving: removal.leaving, now: list.now, actions };
  useEffect(() => input.current.focus(), []);

  const onKeyDown = (event) => {
    event.stopPropagation();
    const run = keyAction(event, { ...view, isInSearch: event.target === input.current });
    if (!run) {
      return;
    }
    event.preventDefault();
    run();
  };
  const onMouseDown = (event) => {
    if (event.target !== input.current) {
      event.preventDefault();
    }
  };
  const Block = list.view === 'projects' ? ProjectBlock : RecentBlock;
  const filters = Object.entries(FILTER_LABELS).map(([id, label]) => ({ id, label, count: layout.counts[id] }));
  const card = html`
    <div class=${isPage ? 'card pal page' : 'card pal'} role=${isPage ? 'region' : 'dialog'} aria-modal=${isPage ? undefined : 'true'}
      aria-label="Pages" onKeyDown=${onKeyDown} onMouseDown=${onMouseDown}>
      <label class="search">
        <${Icon.search} />
        <input ref=${input} value=${query} placeholder="Search pages" aria-label="Search pages" autocomplete="off" spellcheck="false"
          role="combobox" aria-expanded="true" aria-controls="pages-list" aria-autocomplete="list"
          aria-activedescendant=${selected ? rowId(selected) : undefined} onInput=${(event) => actions.search(event.currentTarget.value)} />
      </label>
      <div class="controls">
        <${Segmented} label="Show" options=${filters} value=${filter} onPick=${actions.filter} />
        <${Segmented} label="Order" options=${VIEW_OPTIONS} value=${list.view} onPick=${actions.view} />
      </div>
      <div class="list" id="pages-list" role="listbox" aria-label="Pages" ref=${rows}>
        ${layout.blocks.map((block) => html`<${Block} key=${block.key} block=${block} view=${view} />`)}
        ${layout.blocks.length === 0 && html`<${Empty} query=${query} filter=${filter} />`}
      </div>
      <${Footer} view=${view} query=${query} version=${overview.update?.current ?? ''} />
    </div>
  `;
  if (isPage) {
    return card;
  }
  return html`
    <div class="palette">
      <div class="scrim" onClick=${onClose} />
      <div class="pal-at" style=${`top: max(7%, ${room.top + GAP}px); bottom: ${room.bottom + GAP}px`}>${card}</div>
    </div>
  `;
}
