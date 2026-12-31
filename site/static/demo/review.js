import { html, useLayoutEffect, useRef } from '/_fusen/vendor/htm-preact.js';
import { changesPill, Controls } from '/_fusen/overlay/controls.js';
import { NO_SPOTS } from '/_fusen/overlay/state.js';
import { Report } from './report.js';
import { ShareDemo, showQr } from './share.js';
import { composerOf, forOverlay, lookOf } from './state.js';
import { ACTIONS, Review, useReview } from './threads.js';
import { noop, Overlay, steer } from './ui.js';

const PAGES = { title: 'Checkout latency RCA', isOpen: false, onClick: noop };

// appOf is a moment of the demo as the overlay's own controls get a page's: what they read is here, and nothing they
// call does anything.
function appOf(state, isPhone) {
  const viewer = isPhone ? 'phone' : 'owner';
  const threads = state.threads.map((thread) => forOverlay(thread));
  return {
    viewer,
    isPhone,
    ui: {
      mode: state.mode,
      panel: state.isSharing ? 'share' : null,
      openId: state.openId,
      composer: composerOf(state),
      isSheetFolded: state.isSheetFolded,
      isFolded: false,
    },
    data: { agent: { state: state.agent }, threads, serverLost: null },
    numbered: threads.map((thread, index) => ({ thread, number: index + 1 })),
    isUnread: (thread) => thread.author === 'guest',
    look: lookOf(state, viewer),
    actions: ACTIONS,
    frame: { changes: { count: state.changed.length, position: -1 }, spots: NO_SPOTS, post: noop },
    toaster: {
      toast: state.toast && { ...state.toast, key: state.toast.text, action: { label: 'Show', run: noop } },
      dismiss: noop,
    },
    serverVersion: { isChanged: false },
    spot: null,
    dispatch: noop,
    keepSpot: noop,
    onBox: noop,
  };
}

// ownerOf is what only the owner's laptop has: the pages, and sharing.
const ownerOf = (state, { frame }) => ({
  pages: PAGES,
  share: {
    isOpen: state.isSharing,
    isLive: state.isSharing || state.cursors.length > 0,
    unpublished: 0,
    onClick: noop,
  },
  sharePanel: html`<${ShareDemo} />`,
  pill: changesPill(frame),
});

function DemoControls({ state, isPhone }) {
  const app = appOf(state, isPhone);
  return html`<${Controls} app=${app} owner=${isPhone ? undefined : ownerOf(state, app)} />`;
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
      <${DemoControls} state=${state} isPhone=${isPhone} />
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
