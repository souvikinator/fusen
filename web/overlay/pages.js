const PAGE_FILTERS = ['all', 'needs', 'shared'];
export const PAGE_VIEWS = ['recent', 'projects'];

const TILE_COLORS = ['#6c7cf0', '#1f9d8c', '#d9487a', '#c7780f', '#7a5ce0', '#2f86d6'];
const AGENT_RANK = { working: 2, listening: 1 };
const DAY_MS = 24 * 60 * 60 * 1000;

export function newCount(heard, seen) {
  return seen === null ? 0 : heard.filter(({ id, at }) => seen[id] === undefined || at > seen[id]).length;
}

export const folderName = (folder) => folder.split(/[/\\]/).findLast(Boolean) ?? folder;

export function tileColor(folder) {
  let hash = 0;
  for (const char of folder) {
    hash = (hash * 31 + char.codePointAt(0)) % 1_000_003;
  }
  return TILE_COLORS[hash % TILE_COLORS.length];
}

const ONLINE = new Set(['cloudflare', 'gist']);
export const onlinePlaces = (item) => item.live.filter((name) => ONLINE.has(name));

// A page needs you when someone wrote that you haven't seen, or the agent left an ask with No answer.
const doesNeedYou = (item) => item.fresh > 0 || item.unanswered > 0;
const isShared = (item) => item.live.length > 0;
const FILTERS = { all: () => true, needs: doesNeedYou, shared: isShared };

function doesMatch(item, query) {
  const words = query.trim().toLowerCase();
  return words === '' || `${item.title} ${item.file} ${item.folder}`.toLowerCase().includes(words);
}

const startOfDay = (now) => new Date(now).setHours(0, 0, 0, 0);

export function dayOf(iso, now) {
  const today = startOfDay(now);
  const at = Date.parse(iso);
  if (at >= today) {
    return 'today';
  }
  return at >= startOfDay(today - DAY_MS / 2) ? 'yesterday' : 'earlier';
}

export function whenLabel(iso, now) {
  const at = new Date(iso);
  switch (dayOf(iso, now)) {
    case 'today': {
      return at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    }
    case 'yesterday': {
      return 'Yesterday';
    }
    default: {
      const isThisYear = at.getFullYear() === new Date(now).getFullYear();
      return at.toLocaleDateString([], { month: 'short', day: 'numeric', year: isThisYear ? undefined : 'numeric' });
    }
  }
}

const RECENT = [
  ['today', 'Today'],
  ['yesterday', 'Yesterday'],
  ['earlier', 'Earlier'],
];

function recentBlocks(items, hereId, now) {
  const here = items.filter((item) => item.id === hereId);
  const rest = items.filter((item) => item.id !== hereId);
  const days = RECENT.map(([day, label]) => ({
    key: day,
    label,
    items: rest.filter((item) => dayOf(item.activeAt, now) === day),
  }));
  return [{ key: 'here', label: 'This page', items: here }, ...days].filter((block) => block.items.length > 0);
}

function busiest(items) {
  let best = 'offline';
  for (const { agent } of items) {
    if ((AGENT_RANK[agent.state] ?? 0) > (AGENT_RANK[best] ?? 0)) {
      best = agent.state;
    }
  }
  return best;
}

function projectBlocks(items, folded, isSearching) {
  const byFolder = Map.groupBy(items, (item) => item.folder);
  return [...byFolder].map(([folder, inFolder]) => ({
    key: folder,
    label: folderName(folder),
    folder,
    items: inFolder,
    state: busiest(inFolder),
    isFolded: !isSearching && folded.includes(folder),
  }));
}

const byActivity = (a, b) => b.activeAt.localeCompare(a.activeAt) || a.id.localeCompare(b.id);

export function listPages(items, { hereId, query, filter, view, folded, now }) {
  const found = items.filter((item) => doesMatch(item, query)).toSorted(byActivity);
  const counts = Object.fromEntries(PAGE_FILTERS.map((id) => [id, found.filter((item) => FILTERS[id](item)).length]));
  const shown = found.filter((item) => FILTERS[filter](item));
  const blocks =
    view === 'projects' ? projectBlocks(shown, folded, query.trim() !== '') : recentBlocks(shown, hereId, now);
  const order = blocks.flatMap((block) => (block.isFolded ? [] : block.items.map((item) => item.id)));
  return { counts, blocks, order };
}

export const selectedIn = (order, wanted, hereId) =>
  order.includes(wanted) ? wanted : (order.find((id) => id !== hereId) ?? order[0] ?? '');

export function stepFrom(order, selected, step) {
  if (order.length === 0) {
    return '';
  }
  const at = order.indexOf(selected);
  return order[(at + step + order.length) % order.length];
}

export function neighbourOf(order, id) {
  const at = order.indexOf(id);
  return order[at + 1] ?? order[at - 1] ?? '';
}
