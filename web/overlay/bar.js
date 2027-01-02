import { html, useCallback, useEffect, useLayoutEffect, useRef } from '/_fusen/vendor/htm-preact.js';
import { SITE } from './api.js';
import { onMenuKeys, Text, useFocusFirstRow } from './components.js';
import { barBox, clamp, dockStart, placePop, roomAt, spotOf, unionOf } from './geometry.js';
import { Icon, Logo } from './icons.js';
import { firstLine } from './markdown.js';
import {
  authorLabel,
  bodyOf,
  hereText,
  listOf,
  messagesOf,
  personName,
  pinTone,
  placeOf,
  spotChange,
  threadState,
} from './state.js';
import { Avatar } from './thread.js';
import { waitingText } from './published.js';
import { initial, plural, trackPointer } from './util.js';

const NUDGE = 0.04;

function viewOf(dock) {
  return { width: dock.clientWidth, height: dock.clientHeight };
}

function sizeOf(element) {
  return { width: element.offsetWidth, height: element.offsetHeight };
}

function layOut(dock, spot) {
  const bar = dock.querySelector(':scope > .toolbar');
  const view = viewOf(dock);
  const box = barBox(spot, sizeOf(bar), view);
  bar.style.left = `${box.x}px`;
  bar.style.top = `${box.y}px`;
  let at = dockStart(box, view);
  let reach = box;
  for (const pop of dock.querySelectorAll(':scope > .dpop')) {
    pop.style.setProperty('--avail', `${roomAt(at, view)}px`);
    const size = sizeOf(pop);
    const placed = placePop(at, box, view, size);
    pop.style.left = `${placed.left}px`;
    pop.style.top = `${placed.top}px`;
    at = placed.next;
    if (pop.classList.contains('wide')) {
      reach = unionOf(reach, { x: placed.left, y: placed.top, ...size });
    }
  }
  dock.dataset.bar = at.isBelow ? 'top' : 'bottom';
  return { ...box, reach };
}

const isSameRect = (a, b) => a?.x === b.x && a?.y === b.y && a?.width === b.width && a?.height === b.height;
const isSameBox = (a, b) => isSameRect(a, b) && isSameRect(a.reach, b.reach);

function useDockLayout(spot, setBox) {
  const dock = useRef();
  const spotNow = useRef(spot);
  spotNow.current = spot;
  const lay = useCallback(() => {
    const next = layOut(dock.current, spotNow.current);
    setBox((current) => (isSameBox(current, next) ? current : next));
  }, [setBox]);
  useLayoutEffect(() => {
    lay();
  });
  useEffect(() => {
    const observer = new ResizeObserver(lay);
    observer.observe(dock.current);
    for (const child of dock.current.children) {
      observer.observe(child);
    }
    return () => observer.disconnect();
  });
  return { dock, lay };
}

function startDrag(event, { dock, onDrop }) {
  const bar = event.currentTarget;
  const grabbed = bar.getBoundingClientRect();
  const origin = dock.getBoundingClientRect();
  const offset = { x: event.clientX - grabbed.left, y: event.clientY - grabbed.top };
  let spot = null;
  const move = (moved) => {
    spot = spotOf(
      moved.clientX - origin.left - offset.x,
      moved.clientY - origin.top - offset.y,
      sizeOf(bar),
      viewOf(dock),
    );
    layOut(dock, spot);
  };
  const stop = () => {
    bar.classList.remove('dragging');
    if (spot) {
      onDrop(spot);
    }
  };
  bar.classList.add('dragging');
  trackPointer(event, { onMove: move, onEnd: stop });
}

const isEmptySpot = (target) => !target.closest('button:not(.grip), a, input, textarea, select');

export function useBarDrag(spot, keep, setBox) {
  const { dock } = useDockLayout(spot, setBox);
  const onPointerDown = (event) => {
    if (event.button !== 0 || !isEmptySpot(event.target)) {
      return;
    }
    event.preventDefault();
    startDrag(event, { dock: dock.current, onDrop: keep });
  };
  const onGripKey = (event) => {
    const step = { ArrowLeft: [-NUDGE, 0], ArrowRight: [NUDGE, 0], ArrowUp: [0, -NUDGE], ArrowDown: [0, NUDGE] }[
      event.key
    ];
    if (event.key === 'Home') {
      keep(null);
    } else if (step) {
      const from = spot ?? { fx: 0.5, fy: 1 };
      keep({ fx: clamp(from.fx + step[0], 0, 1), fy: clamp(from.fy + step[1], 0, 1) });
    } else {
      return;
    }
    event.preventDefault();
  };
  return { dock, onPointerDown, onGripKey };
}

const shareTip = ({ isLive, unpublished, held, behind, stuck }) => {
  if (stuck) {
    return `Share · ${stuck}`;
  }
  if (unpublished > 0 || held > 0) {
    return `Share · ${waitingText({ unpublished, held })}`;
  }
  if (behind) {
    return `Share · not on ${behind} yet`;
  }
  return isLive ? 'Shared' : 'Share';
};

const TOOLS = {
  share: (tool) => ({
    icon: Icon.share,
    tip: shareTip(tool),
    tone: tool.isLive ? 'sharing' : '',
    // A place that can't reach people (red) matters more than changes that aren't out everywhere yet (amber).
    dot: (tool.stuck && 'pdot stuck') || ((tool.unpublished > 0 || tool.held > 0 || Boolean(tool.behind)) && 'pdot'),
    popup: 'dialog',
  }),
  more: (tool) => ({ icon: Icon.more, tip: 'More', popup: 'menu', hasNews: tool.hasNews }),
};

function Tool({ id, tool, buttonRef }) {
  const look = TOOLS[id](tool);
  const state = [tool.isOpen ? 'open' : '', look.tone ?? ''].join(' ');
  const onKeyDown = (event) => {
    if (tool.isOpen || look.popup !== 'menu' || event.key !== 'ArrowDown') {
      return;
    }
    event.preventDefault();
    tool.onClick(event);
  };
  return html`
    <button class="tool ${state}" ref=${buttonRef} data-tip=${look.tip} aria-label=${look.tip}
      aria-haspopup=${look.popup} aria-expanded=${tool.isOpen} onClick=${tool.onClick} onKeyDown=${onKeyDown}>
      <${look.icon} />
      ${look.dot && html`<span class=${look.dot} />`}
      ${look.hasNews && html`<span class="ndot" />`}
    </button>
  `;
}

const FACES_SHOWN = 2;

const Face = ({ person, name = personName(person) }) => html`
  <span class="face ${person.role}" aria-hidden="true">
    ${initial(name)}
  </span>
`;

function Faces({ people, buttonRef }) {
  const { list, isOpen, onClick } = people;
  const rest = list.length - FACES_SHOWN;
  return html`
    <button class="faces ${isOpen ? 'open' : ''}" ref=${buttonRef} data-tip=${`${list.length + 1} here`}
      aria-label=${hereText(list)} aria-haspopup="dialog" aria-expanded=${isOpen} onClick=${onClick}>
      ${list.slice(0, FACES_SHOWN).map((person) => html`<${Face} key=${person.key} person=${person} />`)}
      ${rest > 0 && html`<span class="face more" aria-hidden="true">+${rest}</span>`}
    </button>
  `;
}

export function PeopleList({ people, you }) {
  return html`
    <div class="card plist" role="dialog" aria-label="Who's here">
      <div class="prow"><${Face} person=${you} name="You" /><span class="meta"><b>You</b><small>Here now</small></span></div>
      ${people.map(
        (person) => html`
          <div class="prow" key=${person.key}>
            <${Face} person=${person} /><span class="meta"><b>${personName(person)}</b><small>${placeOf(person)}</small></span>
          </div>
        `,
      )}
    </div>
  `;
}

function AgentStatus({ status }) {
  return html`
    <span class="status" data-tip=${status.tip} role="status" aria-label=${status.tip}>
      ${
        status.isWorking
          ? html`<span class="spin" /><span class="state">Working</span>`
          : html`<span class="dot ${status.state}" />${status.state === 'stopped' && html`<span class="state stopped">${status.tip}</span>`}`
      }
    </span>
  `;
}

function useFocusBack(openTool, isFolded) {
  const buttons = useRef({});
  const last = useRef({ openTool, isFolded });
  useLayoutEffect(() => {
    const before = last.current;
    last.current = { openTool, isFolded };
    const isClosed = before.openTool !== '' && before.openTool !== openTool;
    const isFoldFlipped = before.isFolded !== isFolded;
    if ((isClosed || isFoldFlipped) && document.activeElement === document.body) {
      buttons.current[isFolded ? 'unfold' : before.openTool || 'more']?.focus();
    }
  }, [openTool, isFolded]);
  return (id) => (element) => {
    buttons.current[id] = element;
  };
}

const SiteLink = ({ address }) => html`
  <a class="pagename site" href=${address} target="_blank" rel="noopener" aria-label="fusen, website (opens in a new tab)">
    <${Logo} /><span class="word">fusen</span><${Icon.external} />
  </a>
`;

function PageName({ page, site, buttonRef }) {
  if (site) {
    return html`<${SiteLink} address=${site} />`;
  }
  if (page === undefined) {
    return html`<span class="pagename"><${Logo} /></span>`;
  }
  return html`
    <button class="pagename ${page.isOpen ? 'open' : ''}" ref=${buttonRef} data-tip="Pages (P)" aria-label="Pages (P)"
      aria-haspopup="dialog" aria-expanded=${page.isOpen} onClick=${page.onClick}>
      <${Logo} />${page.title && html`<span class="t">${page.title}</span>`}<span class="caret"><${Icon.down} /></span>
    </button>
  `;
}

const commentsTip = ({ open, unread }) =>
  ['Comments', open > 0 ? `${open} open` : '', unread > 0 ? `${unread} new` : ''].filter(Boolean).join(', ');

function CommentTools({ comment, list, listRef }) {
  const tip = commentsTip(list);
  return html`
    <span class="cgroup">
      <button class="half ${comment.isOn ? 'on' : ''}" data-tip="Comment (C)" aria-label="Comment (C)" aria-pressed=${comment.isOn}
        onClick=${comment.onClick}><${Icon.plus} /></button>
      <i />
      <button class="half ${list.isOpen ? 'open' : ''}" ref=${listRef} data-tip=${tip} aria-label=${tip}
        aria-haspopup="dialog" aria-expanded=${list.isOpen} onClick=${list.onClick}>
        <span class="cicon"><${Icon.comment} />${list.unread > 0 && html`<span class="newdot" />`}</span>${list.open > 0 && html`<b>${list.open}</b>`}
      </button>
    </span>
  `;
}

function BarEnd({ people, status, isFolded, keep, onUnfold }) {
  const hasFaces = !isFolded && people?.list.length > 0;
  return html`
    ${(hasFaces || status) && html`<span class="sep" />`}
    ${hasFaces && html`<${Faces} people=${people} buttonRef=${keep('people')} />`}
    ${status && html`<${AgentStatus} status=${status} />`}
    ${
      isFolded &&
      html`<button class="tool" ref=${keep('unfold')} data-tip="Show the toolbar" aria-label="Show the toolbar"
        onClick=${onUnfold}><${Icon.up} /></button>`
    }
  `;
}

const POPUPS = ['pages', 'list', 'people'];

export function Toolbar({ tools, controls, status, isFolded, drag, onUnfold }) {
  const isBusy = status?.isWorking === true;
  const openTool = [...POPUPS, ...tools].find((id) => controls[id]?.isOpen) ?? '';
  const keep = useFocusBack(openTool, isFolded);
  return html`
    <div class="toolbar ${isBusy ? 'busy' : ''} ${isFolded ? 'folded' : ''}" onPointerDown=${drag.onPointerDown}>
      <button class="grip" data-tip="Drag to move" aria-label="Move the bar (arrow keys, Home to reset)"
        onKeyDown=${drag.onGripKey}><${Icon.grip} /></button>
      ${
        !isFolded &&
        html`<${PageName} page=${controls.pages} site=${controls.site} buttonRef=${keep('pages')} /><span class="sep" />
          <${CommentTools} comment=${controls.comment} list=${controls.list} listRef=${keep('list')} />`
      }
      ${tools.map((id) => html`<${Tool} key=${id} id=${id} tool=${controls[id]} buttonRef=${keep(id)} />`)}
      <${BarEnd} people=${controls.people} status=${status} isFolded=${isFolded} keep=${keep} onUnfold=${onUnfold} />
    </div>
  `;
}

const MENU_ROWS = {
  update: (menu) => ({
    icon: Icon.update,
    label: 'Update fusen',
    tag: menu.latest,
    tone: 'update',
    rule: 'below',
    run: menu.onUpdate,
  }),
  name: (menu) => ({
    icon: Icon.person,
    label: menu.name ? `Name: ${menu.name}` : 'Set your name',
    run: menu.onRename,
  }),
  theme: (menu) => ({
    icon: menu.isDark ? Icon.sun : Icon.moon,
    label: menu.isDark ? 'Light page' : 'Dark page',
    run: menu.onTheme,
  }),
  fold: (menu) => ({ icon: Icon.down, label: 'Hide toolbar', run: menu.onFold }),
  website: () => ({
    icon: Logo,
    label: 'fusen',
    tone: 'site',
    rule: 'above',
    opensTab: true,
    run: () => window.open(SITE, '_blank', 'noopener'),
  }),
};

export function MoreMenu({ rows, menu, isByKeyboard, onClose }) {
  const box = useRef();
  useFocusFirstRow(box, isByKeyboard);
  const pick = (run) => {
    onClose();
    run();
  };
  return html`
    <div class="card menu" role="menu" aria-label="More" ref=${box} onKeyDown=${onMenuKeys}>
      ${rows.map((id) => {
        const row = MENU_ROWS[id](menu);
        const rule = html`<hr key=${`${id}-rule`} />`;
        return [
          row.rule === 'above' && rule,
          html`<button key=${id} class=${row.tone ?? ''} role="menuitem" aria-label=${row.opensTab ? `${row.label} website (opens in a new tab)` : undefined} onClick=${() => pick(row.run)}>
            <${row.icon} />${row.label}${row.tag && html`<span class="tag">${row.tag}</span>`}${row.opensTab && html`<${Icon.external} />`}</button>`,
          row.rule === 'below' && rule,
        ];
      })}
    </div>
  `;
}

const TABS = [
  ['open', 'Open'],
  ['resolved', 'Resolved'],
  ['all', 'All'],
];

const EMPTY = {
  open: 'No open comments. Press C, then click the page.',
  resolved: 'Nothing resolved yet.',
  all: 'No comments yet. Press C, then click the page.',
};

function ListRow({ item, look, isUnread, note, onGoto }) {
  const { thread, number } = item;
  const messages = messagesOf(thread);
  const latest = messages.at(-1);
  const state = threadState(thread, look);
  const tone = pinTone(thread, look);
  return html`
    <button class="citem ${isUnread ? 'unread' : ''}" onClick=${() => onGoto(thread.id)}>
      <span class="mp ${tone}">${number}${isUnread && html`<span class="new" />`}</span>
      <span class="top">
        <b>${authorLabel(latest, look.viewer)}</b>${messages.length > 1 && html`<span>· ${plural(messages.length - 1, 'reply', 'replies')}</span>`}
        ${state && html`<span class="label ${state.tone}">${state.text}</span>`}
      </span>
      <p>${firstLine(bodyOf(latest))}</p>
      ${note !== '' && html`<small>${note}</small>`}
    </button>
  `;
}

export function CommentList({ numbered, tab, look, isUnread, spots, onTab, onGoto }) {
  const { counts, fresh, earlier } = listOf(numbered, { tab, isNew: isUnread });
  const row = (item, isNew) =>
    html`<${ListRow} key=${item.thread.id} item=${item} look=${look} isUnread=${isNew}
      note=${spotChange(item.thread, spots)} onGoto=${onGoto} />`;
  return html`
    <div class="card listpop" role="dialog" aria-label="Comments">
      <div class="tabs" role="tablist">
        ${TABS.map(
          ([id, label]) => html`<button key=${id} role="tab" aria-selected=${tab === id} class=${tab === id ? 'on' : ''}
            onClick=${() => onTab(id)}>${label} ${counts[id]}</button>`,
        )}
      </div>
      ${fresh.length > 0 && html`<div class="lhead">New</div>${fresh.map((item) => row(item, true))}`}
      ${fresh.length > 0 && earlier.length > 0 && html`<div class="lhead">Earlier</div>`}
      ${earlier.map((item) => row(item, false))}
      ${fresh.length + earlier.length === 0 && html`<p class="empty">${EMPTY[tab]}</p>`}
    </div>
  `;
}

export function Toast({ toast, onDone }) {
  const run = () => {
    onDone?.();
    toast.action.run();
  };
  return html`
    <div class="toast ${toast.tone ?? ''}" role="status" key=${toast.key}>
      ${toast.isBusy && html`<i class="spin" />`}
      ${toast.who && html`<${Avatar} author=${toast.who.author} name=${toast.who.name} />`}
      <span><${Text} text=${toast.text} /></span>
      ${toast.action && html`<button onClick=${run}>${toast.action.label}</button>`}
    </div>
  `;
}

export const Hint = ({ text }) => html`<div class="toast" role="status"><span>${text}</span></div>`;

export function ChangesPill({ changes, onNext, onDismiss }) {
  const where =
    changes.position >= 0 ? html`<span class="sub">${changes.position + 1} of ${changes.count}</span>` : null;
  return html`
    <div class="pill">
      <button class="pill-main" data-tip="Jump to the next change" onClick=${onNext}>
        <span class="gdot" />${plural(changes.count, 'change')} ${where}<${Icon.down} />
      </button>
      <button class="hb" data-tip="Hide the changes" aria-label="Hide the changes" onClick=${onDismiss}><${Icon.close} /></button>
    </div>
  `;
}

export function UnpublishedPill({ waiting, version, isBusy, hasMarks, onNext, onPublish }) {
  const text = html`<span class="pdot" />${waitingText(waiting)}<span class="sub"> · others see version ${version}</span>`;
  return html`
    <div class="pill">
      ${hasMarks ? html`<button class="pill-main" data-tip="Jump to the next change" onClick=${onNext}>${text}</button>` : html`<span class="pill-main">${text}</span>`}
      <button key="publish" class="btn ink sm" disabled=${isBusy} onClick=${onPublish}>${isBusy ? 'Publishing…' : 'Publish'}</button>
    </div>
  `;
}

export function Dock({ drag, bar, pops, cover }) {
  return html`
    <div class="dock" ref=${drag.dock}>
      ${cover}
      ${bar}
      ${pops.filter(Boolean).map((pop) => html`<div class="dpop ${pop.wide ? 'wide' : ''}" key=${pop.key}>${pop.content}</div>`)}
    </div>
  `;
}
