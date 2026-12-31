import { html, useEffect, useLayoutEffect, useRef, useState } from '/_fusen/vendor/htm-preact.js';
import { Markdown, onMenuKeys, QuoteLine, stopClick, useFocusFirstRow, useOneAtATime } from './components.js';
import { CARD_WIDTH, cardBox, cardRoom, centredCard, fitCard, resizedCard } from './geometry.js';
import { useMeasuredHeight, useStill } from './hooks.js';
import { Icon } from './icons.js';
import { firstLine } from './markdown.js';
import { RowConfirm, RowDelete, useRemoval } from './removal.js';
import { Shot, ShotTag, useShot, useShownMessage } from './shot.js';
import {
  authorLabel,
  bodyOf,
  composerModes,
  isNewSince,
  isUnanswered,
  laneGroups,
  lastRow,
  messagesOf,
  MODES,
  pinTone,
  threadState,
  typingSpot,
} from './state.js';
import { useCardSize } from './storage.js';
import { GUEST_NAME_LENGTH, initial, placeAt, timeAgo, trackPointer } from './util.js';

const RESIZE_STEP = 24;
const KEY_GROWTH = {
  ArrowRight: { x: RESIZE_STEP, y: 0 },
  ArrowLeft: { x: -RESIZE_STEP, y: 0 },
  ArrowDown: { x: 0, y: RESIZE_STEP },
  ArrowUp: { x: 0, y: -RESIZE_STEP },
};

const roomFor = (scroll, clear) => cardRoom(scroll, { width: innerWidth, height: innerHeight }, clear);

const boxStyle = (box, isSized) =>
  isSized ? `${placeAt(box.left, box.top)}; width:${box.width}px; height:${box.height}px` : placeAt(box.left, box.top);

const towardCorner = (box, growth) => ({
  x: box.side === 'right' ? growth.x : -growth.x,
  y: box.edge === 'bottom' ? growth.y : -growth.y,
});

function useCardBox({ point, scroll, clear, measured }) {
  const [saved, keep] = useCardSize();
  const [side, setSide] = useState();
  const [dragged, setDragged] = useState(null);
  const room = roomFor(scroll, clear);
  const size = saved ? fitCard(saved, room, point) : { width: CARD_WIDTH, height: measured };
  const box = dragged ?? (point ? cardBox(point, size, room, side) : centredCard(size, room));
  const startOf = (card) => ({ ...box, width: card.offsetWidth, height: card.offsetHeight });
  const settle = (next, from) => {
    keep({ width: next.width, height: next.height });
    setSide(from.side);
  };
  const onPointerDown = (event) => {
    if (event.button !== 0) {
      return;
    }
    event.preventDefault();
    const handle = event.currentTarget;
    const start = startOf(handle.parentElement);
    let last = null;
    const move = (moved) => {
      last = resizedCard(start, { x: moved.clientX - event.clientX, y: moved.clientY - event.clientY }, room);
      setDragged(last);
    };
    const end = () => {
      if (last) {
        settle(last, start);
      }
      setDragged(null);
    };
    trackPointer(event, { onMove: move, onEnd: end });
  };
  const reset = () => {
    keep(null);
    setSide(undefined);
  };
  const onKeyDown = (event) => {
    const growth = KEY_GROWTH[event.key];
    if (event.key === 'Home') {
      reset();
    } else if (growth) {
      const start = startOf(event.currentTarget.parentElement);
      settle(resizedCard(start, towardCorner(start, growth), room), start);
    } else {
      return;
    }
    event.preventDefault();
  };
  return {
    box,
    isSized: saved !== null || dragged !== null,
    isDragging: dragged !== null,
    onPointerDown,
    onKeyDown,
    reset,
  };
}

const Corner = ({ card }) => html`
  <button class="corner ${card.box.side} ${card.box.edge}" aria-label="Resize the thread (arrow keys, Home to reset)"
    onPointerDown=${card.onPointerDown} onKeyDown=${card.onKeyDown} onDblClick=${card.reset}><${Icon.resize} /></button>
`;

export const Avatar = ({ author, name }) => html`
  <span class="av ${author}" aria-hidden="true">${author === 'agent' ? html`<${Icon.spark} />` : initial(name)}</span>
`;

const TypeRow = () => html`<div class="typerow" role="status"><span>Agent is writing</span><i /><i /><i /></div>`;

const rowClass = (comment, removal, isShown) =>
  [
    'msg',
    isShown && 'shown',
    removal.canDelete(comment.id) && 'can',
    removal.isMarked(comment.id) && 'doomed',
    removal.isPicked(comment.id) && 'selected',
    comment.withdrawn && 'gone',
  ]
    .filter(Boolean)
    .join(' ');

function Message({ comment, view, removal, onReveal }) {
  const name = authorLabel(comment, view.viewer);
  const canReveal = view.viewer !== 'guest' && comment.private && comment.author === 'agent';
  const { row, isShown } = useShownMessage(view.shot, comment);
  return html`
    <div class=${rowClass(comment, removal, isShown)} ref=${row} onClick=${(event) => removal.onTap(event, comment.id)}>
      <${Avatar} author=${comment.author} name=${name} />
      <div class="who">${name}<span class="meta">${timeAgo(comment.createdAt)}</span>${view.isNew(comment) && html`<span class="ndot" aria-label="New" />`}<${ShotTag} shot=${view.shot} comment=${comment} /></div>
      <div class="body md"><${Markdown} text=${bodyOf(comment)} /></div>
      <div class="racts">
        ${canReveal && html`<button class="mini" onClick=${() => onReveal(comment.id)}>Make public</button>`}
        <${RowDelete} removal=${removal} id=${comment.id} />
      </div>
    </div>
    ${removal.confirmAfter === comment.id && html`<${RowConfirm} key=${removal.askedId} removal=${removal} />`}
  `;
}

const Lane = ({ comments, view, hasTyping, removal, onReveal }) => html`
  <div class="lane">
    <div class="lane-h"><${Icon.lock} />Only you and the agent</div>
    ${comments.map((comment) => html`<${Message} key=${comment.id} comment=${comment} view=${view} removal=${removal} onReveal=${onReveal} />`)}
    ${hasTyping && html`<${TypeRow} />`}
  </div>
`;

function useStickToEnd(last) {
  const box = useRef();
  useLayoutEffect(() => {
    box.current.scrollTop = box.current.scrollHeight;
  }, [last]);
  return box;
}

function Messages({ thread, view, removal, onReveal }) {
  const typing = typingSpot(thread, view);
  const inLane = (comments) => typing?.isInLane === true && comments.some((comment) => comment.id === typing.askId);
  const box = useStickToEnd(lastRow(thread, view));
  return html`
    <div class="msgs" ref=${box}>
      ${laneGroups(thread).map((group) =>
        group.kind === 'lane'
          ? html`<${Lane} key=${group.comments[0].id} comments=${group.comments} view=${view} hasTyping=${inLane(group.comments)} removal=${removal} onReveal=${onReveal} />`
          : html`<${Message} key=${group.comment.id} comment=${group.comment} view=${view} removal=${removal} onReveal=${onReveal} />`,
      )}
      ${typing?.isInLane === false && html`<${TypeRow} />`}
    </div>
  `;
}

// The menu opens upwards, as a card's buttons are at its foot, unless it would then start above the screen.
function useOpensDown(menu) {
  const [opensDown, setOpensDown] = useState(false);
  useLayoutEffect(() => {
    setOpensDown(menu.current.getBoundingClientRect().top < 0);
  }, [menu]);
  return opensDown;
}

function ModeMenu({ modes, current, word, isByKeyboard, onPick }) {
  const menu = useRef();
  const opensDown = useOpensDown(menu);
  useFocusFirstRow(menu, isByKeyboard);
  return html`
    <div class="card splitmenu ${opensDown ? 'down' : ''}" role="menu" ref=${menu} onKeyDown=${onMenuKeys}>
      ${modes.map(
        (
          id,
        ) => html`<button key=${id} role="menuitemradio" aria-checked=${id === current} class=${id === current ? 'on' : ''}
          onClick=${() => onPick(id)}>
          <${Icon[MODES[id].icon]} /><span><b>${MODES[id].menu(word)}</b><small>${MODES[id].about}</small></span>
        </button>`,
      )}
    </div>
  `;
}

function SendButton({ modes, mode, word, isEmpty, menu, onSend }) {
  const current = MODES[mode];
  const tone = mode === 'reply' && modes.length === 1 ? 'ink' : current.tone;
  const label = html`${mode === 'reply' ? null : html`<${Icon[current.icon]} />`}${current.label(word)}`;
  if (modes.length === 1) {
    return html`<button class="btn ${tone}" disabled=${isEmpty} onClick=${onSend}>${label}</button>`;
  }
  return html`
    <span class="split">
      <button class="btn ${tone}" disabled=${isEmpty} onClick=${onSend}>${label}</button>
      <button class="btn ${tone} caret" ref=${menu.caret} aria-label="Who sees it" aria-haspopup="menu"
        aria-expanded=${menu.isOpen} onClick=${menu.toggle}><${Icon.down} /></button>
    </span>
  `;
}

const openedBy = (event) => (event.detail === 0 ? 'keyboard' : 'pointer');

function useModeMenu(input) {
  const [state, setState] = useState(null);
  const caret = useRef();
  const close = () => setState(null);
  return {
    caret,
    isOpen: state !== null,
    isByKeyboard: state === 'keyboard',
    toggle: (event) => setState(state === null ? openedBy(event) : null),
    close,
    onKeyDown: (event) => {
      if (state === null || event.key !== 'Escape') {
        return;
      }
      event.stopPropagation();
      close();
      caret.current.focus();
    },
    pick: (setMode) => (id) => {
      setMode(id);
      close();
      input.current.focus();
    },
  };
}

// ReplyBox is where a comment or a reply is written. input is the ref of its text box: the card that holds the box
// decides when the keyboard goes there.
function ReplyBox({ modes, word, isNew, input, onSend, onCancel, children }) {
  const [mode, setMode] = useState(modes[0]);
  const [isEmpty, setIsEmpty] = useState(true);
  const menu = useModeMenu(input);
  const isPrivate = mode === 'askme';
  const firstMode = modes[0];
  useEffect(() => {
    setMode(firstMode);
  }, [firstMode]);
  const grow = () => {
    const box = input.current;
    box.style.height = 'auto';
    box.style.height = `${box.scrollHeight}px`;
    setIsEmpty(box.value.trim() === '');
  };
  const send = useOneAtATime(async () => {
    const text = input.current.value.trim();
    const isSent = text !== '' && (await onSend(text, mode));
    if (!isSent || !input.current) {
      return;
    }
    input.current.value = '';
    grow();
  });
  const onKeyDown = (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      void send();
    } else if (event.key === 'Escape') {
      event.stopPropagation();
      if (menu.isOpen) {
        menu.close();
      } else {
        onCancel();
      }
    }
  };
  return html`
    <div class="rbox ${isNew ? 'flat' : ''} ${isPrivate ? 'priv' : ''}">
      ${isPrivate && html`<div class="privnote"><${Icon.lock} />Only you and the agent see this</div>`}
      ${children}
      <textarea ref=${input} rows=${isNew ? 2 : 1} placeholder=${MODES[mode].placeholder(isNew)} aria-label=${MODES[mode].label(word)}
        onInput=${grow} onKeyDown=${onKeyDown} />
      <div class="ract" onKeyDown=${menu.onKeyDown}>
        <${SendButton} modes=${modes} mode=${mode} word=${word} isEmpty=${isEmpty} menu=${menu} onSend=${send} />
        ${menu.isOpen && html`<${ModeMenu} modes=${modes} current=${mode} word=${word} isByKeyboard=${menu.isByKeyboard} onPick=${menu.pick(setMode)} />`}
        ${modes.length === 1 && mode === 'reply' && html`<span class="hint">Everyone on the link sees it.</span>`}
      </div>
    </div>
  `;
}

function ThreadHead({ thread, number, view, actions, onClose }) {
  const state = threadState(thread, view);
  const isResolved = thread.status === 'resolved';
  const canResolve = view.viewer !== 'guest';
  return html`
    <div class="thead">
      <span class="tnum">#${number}</span>
      ${state && html`<span class="label ${state.tone}">${state.text}</span>`}
      <span class="sp" />
      ${
        canResolve &&
        (isResolved
          ? html`<button class="hb" data-tip="Reopen" aria-label="Reopen" onClick=${() => actions.reopen(thread.id)}><${Icon.undo} /></button>`
          : html`<button class="hb" data-tip="Resolve" aria-label="Resolve" onClick=${() => actions.resolve(thread.id)}><${Icon.check} /></button>`)
      }
      <button class="hb" data-tip="Close" aria-label="Close" onClick=${onClose}><${Icon.close} /></button>
    </div>
  `;
}

function AskAgain({ thread, canAsk, actions }) {
  return html`
    <div class="unanswered">
      <p class="note">The agent stopped before it answered.</p>
      ${canAsk && html`<button class="btn ghost" onClick=${() => actions.askAgain(thread.id)}>Ask again</button>`}
    </div>
  `;
}

function useNewSince(lastSeen, viewer) {
  const [since] = useState(lastSeen);
  return (comment) => isNewSince(comment, since, viewer);
}

function NameRow({ nameInput }) {
  return html`<input class="name" ref=${nameInput} maxlength=${GUEST_NAME_LENGTH} aria-label="Your name"
    placeholder="Your name, shown with your comments" />`;
}

function signOff(guest, nameInput) {
  const typed = nameInput.current?.value.trim() ?? '';
  if (guest && typed) {
    guest.choose(typed);
  }
  return guest && (typed || guest.name);
}

function ThreadContent({ thread, number, look, guest, actions, byTap, spotNote, onClose }) {
  const nameInput = useRef();
  const textInput = useRef();
  const isNew = useNewSince(look.lastSeenOf(thread.id), look.viewer);
  const shot = useShot(thread);
  const view = { ...look, isNew, shot };
  const removal = useRemoval({ thread, viewer: look.viewer, byTap, actions });
  const isOpen = thread.status !== 'resolved';
  const isNameNeeded = guest !== undefined && !guest.name;
  return html`
    <${ThreadHead} thread=${thread} number=${number} view=${view} actions=${actions} onClose=${onClose} />
    ${spotNote.text !== '' && html`<p class="note ${spotNote.isWarning ? 'warn ' : ''}spot-gone">${spotNote.text}</p>`}
    <${QuoteLine} anchor=${thread.anchor} />
    <${Shot} shot=${shot} onBig=${actions.viewBig} />
    <${Messages} thread=${thread} view=${view} removal=${removal} onReveal=${actions.makePublic} />
    ${isUnanswered(thread, look) && html`<${AskAgain} thread=${thread} canAsk=${look.viewer === 'owner'} actions=${actions} />`}
    ${
      isOpen &&
      html`<${ReplyBox} modes=${composerModes(look.viewer, thread)} word="Reply" isNew=${false} input=${textInput}
        onSend=${(text, mode) => actions.reply(thread.id, text, mode, signOff(guest, nameInput))} onCancel=${onClose}>
        ${isNameNeeded && html`<${NameRow} nameInput=${nameInput} />`}
      <//>`
    }
  `;
}

// ThreadPop is an open thread's card, beside its pin; point is null when the page can't place the thread.
export function ThreadPop({ thread, number, point, isMoving, scroll, clear, look, guest, actions, spotNote, onClose }) {
  const [height, popRef] = useMeasuredHeight();
  const beside = useStill(point, isMoving, thread.id);
  const card = useCardBox({ point: beside, scroll, clear, measured: height });
  return html`
    <div class="card pop ${card.isSized ? 'sized' : ''} ${card.isDragging ? 'resizing' : ''}" ref=${popRef}
      style=${boxStyle(card.box, card.isSized)} onClick=${stopClick}>
      <${Corner} card=${card} />
      <${ThreadContent} thread=${thread} number=${number} look=${look} guest=${guest} actions=${actions} byTap=${false}
        spotNote=${spotNote} onClose=${onClose} />
    </div>
  `;
}

// ComposerContent is the comment that is not posted yet. A click on another spot of the page moves it there with
// everything written in it, so it stays the same box for as long as it is open.
function ComposerContent({ composer, look, guest, onPost, onCancel }) {
  const nameInput = useRef();
  const textInput = useRef();
  const isNameNeeded = guest !== undefined && !guest.name;
  // The keyboard goes to the name while that is still to be written, and to the text otherwise: when the box opens,
  // and again each time it moves, because the click on the page that moves it takes the keyboard to the page.
  useEffect(() => {
    const isNameNext = isNameNeeded && nameInput.current.value === '';
    (isNameNext ? nameInput : textInput).current.focus();
  }, [composer.anchor]);
  return html`
    <div class="thead"><b>New comment</b><span class="sp" />
      <button class="hb" data-tip="Cancel (Esc)" aria-label="Cancel" onClick=${onCancel}><${Icon.close} /></button>
    </div>
    <${QuoteLine} anchor=${composer.anchor} />
    <${ReplyBox} modes=${composerModes(look.viewer, null)} word="Comment" isNew=${true} input=${textInput}
      onSend=${(text, mode) => onPost(text, mode, signOff(guest, nameInput))} onCancel=${onCancel}>
      ${isNameNeeded && html`<${NameRow} nameInput=${nameInput} />`}
    <//>
  `;
}

export function ComposerPop({ composer, isMoving, scroll, clear, look, guest, onPost, onCancel }) {
  const [height, popRef] = useMeasuredHeight();
  const beside = useStill(composer, isMoving, composer.anchor);
  return html`
    <div class="pin draft" style=${placeAt(composer.x, composer.y)}>+</div>
    <div class="card pop" ref=${popRef} style=${boxStyle(cardBox(beside, { width: CARD_WIDTH, height }, roomFor(scroll, clear)), false)}
      onClick=${stopClick}>
      <${ComposerContent} composer=${composer} look=${look} guest=${guest} onPost=${onPost} onCancel=${onCancel} />
    </div>
  `;
}

function FoldedLine({ thread, viewer, onUnfold }) {
  const latest = messagesOf(thread).at(-1);
  return html`<button class="folded-line" onClick=${onUnfold}><b>${authorLabel(latest, viewer)}</b> ${firstLine(bodyOf(latest))}</button>`;
}

export function Sheet({ open, composer, look, guest, actions, sheet, spotNote, onClose }) {
  const isFolded = sheet.isFolded && open !== undefined;
  return html`
    <div class="card sheet ${isFolded ? 'folded' : ''}" onClick=${stopClick}>
      ${
        open &&
        html`<button class="grab" aria-label=${isFolded ? 'Show the thread' : 'Fold the thread'} aria-expanded=${!isFolded} onClick=${sheet.onFold} />`
      }
      ${isFolded && html`<div class="thead"><${FoldedLine} thread=${open.thread} viewer=${look.viewer} onUnfold=${sheet.onFold} /></div>`}
      ${
        !isFolded &&
        open &&
        html`<${ThreadContent} key=${open.thread.id} thread=${open.thread} number=${open.number} look=${look} guest=${guest}
          actions=${actions} byTap=${true} spotNote=${spotNote} onClose=${onClose} />`
      }
      ${
        !open &&
        html`<${ComposerContent} composer=${composer} look=${look} guest=${guest}
          onPost=${(text, mode, name) => actions.post(text, composer, name, mode)} onCancel=${onClose} />`
      }
    </div>
  `;
}

export function Pin({ thread, mark, number, point, look, isOpen, isUnread, isFlashing, onClick, onFocus }) {
  const [isHovered, setIsHovered] = useState(false);
  const latest = messagesOf(thread).at(-1);
  const tone = pinTone(thread, look);
  const isWorking = tone === 'working';
  return html`
    <button class="pin ${tone} ${mark} ${isOpen ? 'open' : ''} ${isFlashing ? 'flash' : ''}" style=${placeAt(point.x, point.y)}
      aria-label=${`Comment ${number}`}
      onClick=${(event) => {
        event.stopPropagation();
        onClick();
      }}
      onFocus=${(event) => event.currentTarget.matches(':focus-visible') && onFocus()}
      onMouseEnter=${() => setIsHovered(true)} onMouseLeave=${() => setIsHovered(false)}>
      ${number}
      ${isWorking && html`<span class="typing" aria-hidden="true"><i /><i /><i /></span>`}
      ${isUnread && !isOpen && html`<span class="new" />`}
    </button>
    ${isHovered && !isOpen && !isWorking && html`<div class="peek" style=${placeAt(point.x, point.y)}>${authorLabel(latest, look.viewer)}: ${firstLine(bodyOf(latest))}</div>`}
  `;
}
