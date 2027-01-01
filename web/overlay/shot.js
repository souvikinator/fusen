// A thread's photos: the block in the card, the tags on the answers, and the big view.
import { html, useEffect, useLayoutEffect, useRef, useState } from '/_fusen/vendor/htm-preact.js';
import { PAGE_API } from './api.js';
import { stopClick } from './components.js';
import { clamp } from './geometry.js';
import { Icon } from './icons.js';
import { BIG_VIEW, captionOf, CARD_VIEW, changesOf, tagOf, windowOf } from './photos.js';
import { authorLabel, bodyOf, messagesOf } from './state.js';
import { timeAgo } from './util.js';

const SIDES = ['Before', 'After'];
const MARK_ROOM = 4;

// What the card shows of the thread's photos: the change picked and its side. It opens on the latest change, before it,
// and moves there when another arrives. Unless folded by hand, it is folded while there is only the first photo.
export function useShot(thread) {
  const { first, changes } = changesOf(thread);
  const total = changes.length;
  const [state, setState] = useState({ picked: total, side: 0, isFolded: null });
  useLayoutEffect(() => {
    setState((now) => ({ ...now, picked: total, side: 0 }));
  }, [total]);
  const picked = Math.min(state.picked, total);
  const isFolded = state.isFolded ?? total === 0;
  return {
    first,
    changes,
    picked,
    side: state.side,
    isFolded,
    pick: (k) => setState({ picked: clamp(k, 1, total), side: 0, isFolded: false }),
    turn: (side) => setState((now) => ({ ...now, side })),
    fold: () => setState((now) => ({ ...now, isFolded: !isFolded })),
  };
}

const boxStyle = ({ left, top, width, height }) => `left:${left}%; top:${top}%; width:${width}%; height:${height}%`;

const roomyStyle = ({ left, top, width, height }) =>
  `left:calc(${left}% - ${MARK_ROOM}px); top:calc(${top}% - ${MARK_ROOM}px); ` +
  `width:calc(${width}% + ${2 * MARK_ROOM}px); height:calc(${height}% + ${2 * MARK_ROOM}px)`;

function Marks({ photo, shown }) {
  if (photo.isGap) {
    return html`<i class="gapmark" style=${boxStyle(shown.mark)} />`;
  }
  if (shown.lines.length > 0) {
    return shown.lines.map((line, at) => html`<i key=${at} class="line" style=${boxStyle(line)} />`);
  }
  return html`<i class="mark" style=${roomyStyle(shown.mark)} />`;
}

// A window onto a photo, around its mark. The thumbnail of a folded photo has no marks.
function Lens({ photo, view, kind = '', isMarked = true }) {
  const shown = windowOf(photo, view);
  const { width, left, top } = shown.image;
  return html`
    <span class="lens ${kind}" style=${`aspect-ratio:${shown.ratio}`}>
      <img src=${`${PAGE_API}/photos/${photo.id}`} alt="" draggable="false" style=${`width:${width}%; left:${left}%; top:${top}%`} />
      ${isMarked && html`<${Marks} photo=${photo} shown=${shown} />`}
    </span>
  `;
}

const Stepper = ({ picked, total, onPick }) => html`
  <span class="stepper">
    <button class="hb" aria-label="Earlier change" disabled=${picked === 1} onClick=${() => onPick(picked - 1)}><${Icon.left} /></button>
    <span>Change ${picked} of ${total}</span>
    <button class="hb" aria-label="Later change" disabled=${picked === total} onClick=${() => onPick(picked + 1)}><${Icon.right} /></button>
  </span>
`;

function Views({ shot, onBig }) {
  const change = shot.changes[shot.picked - 1];
  if (!change) {
    return html`<div class="views"><${Lens} photo=${shot.first} view=${CARD_VIEW} /></div>`;
  }
  return html`
    <div class="views" onClick=${() => shot.turn(1 - shot.side)}>
      ${[change.before, change.after].map(
        (photo, side) =>
          html`<${Lens} key=${side} photo=${photo} view=${CARD_VIEW} kind=${side === shot.side ? '' : 'off'} />`,
      )}
      <button class="grow" data-tip="Open big" aria-label="Open big" onClick=${(event) => {
        event.stopPropagation();
        onBig(shot.picked);
      }}><${Icon.grow} /></button>
    </div>
  `;
}

const SideButtons = ({ shot }) => html`
  <span class="seg">
    ${SIDES.map(
      (name, side) =>
        html`<button key=${name} class=${side === shot.side ? 'on' : ''} aria-pressed=${side === shot.side} onClick=${() => shot.turn(side)}>${name}</button>`,
    )}
  </span>
`;

// What the line says where there are no Before and After to press.
const barCaption = (changes) => (changes.length === 0 ? 'Photo from when the comment was made' : captionOf(changes));

// The line under an open photo, and all that is left of a folded one. The arrow stays the same button through both.
function ShotBar({ shot }) {
  const { first, changes, picked, isFolded } = shot;
  const total = changes.length;
  const isFlippable = !isFolded && total > 0;
  return html`
    <figcaption class="shotbar">
      ${isFolded && total === 0 && html`<${Lens} photo=${first} view=${CARD_VIEW} kind="mini-lens" isMarked=${false} />`}
      ${isFlippable ? html`<${SideButtons} shot=${shot} />` : html`<span class="when">${barCaption(changes)}</span>`}
      ${isFlippable && total > 1 && html`<${Stepper} picked=${picked} total=${total} onPick=${shot.pick} />`}
      <button class="hb" data-fold aria-label="Show or hide the photo" aria-expanded=${!isFolded} onClick=${shot.fold}><${Icon.up} /></button>
    </figcaption>
  `;
}

export function Shot({ shot, onBig }) {
  if (!shot.first) {
    return null;
  }
  return html`
    <figure class="shot ${shot.isFolded ? 'folded' : ''}" data-changes=${shot.changes.length || null}>
      ${!shot.isFolded && html`<${Views} shot=${shot} onBig=${onBig} />`}
      <${ShotBar} shot=${shot} />
    </figure>
  `;
}

export function ShotTag({ shot, comment }) {
  const k = shot.changes.findIndex(({ message }) => message?.id === comment.id) + 1;
  if (k === 0) {
    return null;
  }
  return html`
    <button class="tag ${k === shot.picked ? 'on' : ''}" data-tip="See this change in the photo" aria-pressed=${k === shot.picked}
      onClick=${(event) => {
        event.stopPropagation();
        shot.pick(k);
      }}>${tagOf(shot.changes, k)}</button>
  `;
}

// With more than one change, the message that made the picked one is tinted and scrolled into the list's sight.
export function useShownMessage(shot, comment) {
  const row = useRef();
  const isShown = shot.changes.length > 1 && shot.changes[shot.picked - 1]?.message?.id === comment.id;
  useEffect(() => {
    if (!isShown) {
      return;
    }
    const list = row.current.closest('.msgs');
    const [box, around] = [row.current.getBoundingClientRect(), list.getBoundingClientRect()];
    list.scrollTop += Math.min(0, box.top - around.top) + Math.max(0, box.bottom - around.bottom);
  }, [isShown]);
  return { row, isShown };
}

// The keyboard goes to Close while the big view is open, and back where it was after.
function useHeldFocus() {
  const close = useRef();
  useEffect(() => {
    const held = close.current.getRootNode().activeElement;
    close.current.focus();
    return () => held?.focus();
  }, []);
  return close;
}

const Side = ({ name, photo, at }) => html`
  <figure>
    <${Lens} photo=${photo} view=${BIG_VIEW} />
    <figcaption><b>${name}</b> · ${timeAgo(at)}</figcaption>
  </figure>
`;

const Said = ({ comment, viewer }) => html`<span><b>${authorLabel(comment, viewer)}</b> ${bodyOf(comment)}</span>`;

// A change that an answer made is told with it and what it answered.
function WhatWasSaid({ thread, answer, viewer }) {
  const messages = messagesOf(thread);
  const asked = messages[messages.findIndex(({ id }) => id === answer.id) - 1];
  return html`<p class="vsaid"><${Said} comment=${asked} viewer=${viewer} /><${Said} comment=${answer} viewer=${viewer} /></p>`;
}

export function BigView({ thread, number, changes, picked, viewer, onPick, onClose }) {
  const close = useHeldFocus();
  const { message, before, after, createdAt } = changes[picked - 1];
  const earlier = changes[picked - 2];
  return html`
    <div class="viewer" onClick=${stopClick}>
      <div class="scrim" onClick=${onClose} />
      <div class="card vcard" role="dialog" aria-modal="true" aria-label="Before and after">
        <div class="vhead">
          <span class="tnum">#${number}</span>
          ${changes.length > 1 && html`<${Stepper} picked=${picked} total=${changes.length} onPick=${onPick} />`}
          <span class="sp" />
          <button class="hb" ref=${close} aria-label="Close" onClick=${onClose}><${Icon.close} /></button>
        </div>
        <div class="pair">
          <${Side} name="Before" photo=${before} at=${earlier ? (earlier.message ?? earlier).createdAt : thread.createdAt} />
          <${Side} name="After" photo=${after} at=${message?.createdAt ?? createdAt} />
        </div>
        ${message && html`<${WhatWasSaid} thread=${thread} answer=${message} viewer=${viewer} />`}
      </div>
    </div>
  `;
}
