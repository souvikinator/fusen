import { html, useLayoutEffect, useRef } from '/_fusen/vendor/htm-preact.js';
import { ChangesPill, Dock, Hint, Toast, Toolbar, useBarDrag } from '/_fusen/overlay/bar.js';
import { agentStatus, barTools, commentHint } from '/_fusen/overlay/state.js';
import { Sheet } from '/_fusen/overlay/thread.js';
import { Report } from './report.js';
import { ShareDemo, showQr } from './share.js';
import { forOverlay, lookOf, openPin } from './state.js';
import { ACTIONS, Review, useReview } from './threads.js';
import { noop, Overlay, steer } from './ui.js';

const PAGES = { title: 'Checkout latency RCA', isOpen: false, onClick: noop };

// Mirrors toolControls in web/overlay/controls.js with fake state; change them together.
function toolControls(state, isPhone) {
  return {
    pages: isPhone ? undefined : PAGES,
    comment: { isOn: state.mode === 'comment', onClick: noop },
    share: {
      isOpen: state.isSharing,
      isLive: state.isSharing || state.cursors.length > 0,
      unpublished: 0,
      onClick: noop,
    },
    list: {
      isOpen: false,
      open: state.threads.length,
      unread: state.threads.filter((thread) => thread.author === 'guest').length,
      onClick: noop,
    },
    more: { isOpen: false, onClick: noop },
  };
}

// Mirrors sheetPop in web/overlay/controls.js with fake state; change them together.
function sheetPop(state) {
  const pin = openPin(state);
  if (pin === null) {
    return null;
  }
  const open = pin.thread ? { thread: forOverlay(pin.thread), number: pin.number } : undefined;
  const composer = pin.thread ? null : { x: 0, y: 0, anchor: { quote: pin.anchor.quote } };
  const sheet = { isFolded: state.isSheetFolded, onFold: noop };
  return {
    key: 'sheet',
    wide: true,
    content: html`<${Sheet} open=${open} composer=${composer} look=${lookOf(state, 'phone')} actions=${ACTIONS}
      sheet=${sheet} onClose=${noop} />`,
  };
}

// Mirrors notices in web/overlay/controls.js with fake state; change them together.
function notices(state, isPhone) {
  const isHinting = state.mode === 'comment' && state.composer === null;
  const toast = state.toast && { ...state.toast, key: state.toast.text, action: { label: 'Show', run: noop } };
  return [
    isHinting && {
      key: 'hint',
      content: html`<${Hint} text=${commentHint(isPhone)} />`,
    },
    state.changed.length > 0 && {
      key: 'pill',
      content: html`<${ChangesPill} changes=${{ count: state.changed.length, position: -1 }} onNext=${noop} onDismiss=${noop} />`,
    },
    toast && { key: `toast:${toast.key}`, content: html`<${Toast} toast=${toast} onDone=${noop} />` },
  ];
}

function DemoDock({ state, isPhone }) {
  const drag = useBarDrag(null, noop, noop);
  const viewer = isPhone ? 'phone' : 'owner';
  const status = agentStatus(
    { state: state.agent },
    state.threads.map((thread) => forOverlay(thread)),
  );
  const bar = html`<${Toolbar} tools=${barTools(viewer, false)} controls=${toolControls(state, isPhone)} status=${status}
    isFolded=${false} drag=${drag} onUnfold=${noop} />`;
  const panel = isPhone ? sheetPop(state) : state.isSharing && { key: 'share', content: html`<${ShareDemo} />` };
  return html`<${Dock} drag=${drag} bar=${bar} pops=${[panel, ...notices(state, isPhone)]} />`;
}

const drawn = (state) => (ui) => {
  steer(state)(ui);
  if (state.isSharing) {
    showQr(ui);
  }
};

function Chrome({ isPhone }) {
  const { state } = useReview();
  return html`
    <${Overlay} name="chrome" isPhone=${isPhone} onDrawn=${drawn(state)}>
      <${DemoDock} state=${state} isPhone=${isPhone} />
    </${Overlay}>
  `;
}

const FOCUS_MARGIN = { phone: 195, desk: 40 };

function useFocusPart(page, part, margin) {
  useLayoutEffect(() => {
    const target = part ? page.current.querySelector(`[data-part="${CSS.escape(part)}"]`) : null;
    page.current.scrollTop = target ? Math.max(0, target.offsetTop - margin) : 0;
  }, [page, part, margin]);
}

export function ReviewDemo({ layout, state }) {
  const page = useRef();
  useFocusPart(page, layout === 'phone' ? state.focusPart : state.deskFocus, FOCUS_MARGIN[layout]);
  return html`
    <${Review.Provider} value=${{ state, layout }}>
      <div class="review ${layout}">
        <div class="page" ref=${page}><${Report} /></div>
        <${Chrome} isPhone=${layout === 'phone'} />
      </div>
    </${Review.Provider}>
  `;
}
