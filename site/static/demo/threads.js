import { createContext, html, useContext } from '/_fusen/vendor/htm-preact.js';
import { NO_SPOTS, pinTone, spotNote } from '/_fusen/overlay/state.js';
import { ComposerPop, ThreadPop } from '/_fusen/overlay/thread.js';
import { composerOf, forOverlay, lookOf, pinsOf } from './state.js';
import { noop, Overlay, steer } from './ui.js';

export const Review = createContext(null);

export const useReview = () => useContext(Review);

export const ACTIONS = {
  post: noop,
  reply: noop,
  resolve: noop,
  reopen: noop,
  remove: noop,
  makePublic: noop,
};

const HERE = { x: 0, y: 0 };
const NO_BAR = { top: 0, bottom: 0 };

function Popover({ pin }) {
  const { state } = useReview();
  const look = lookOf(state, 'owner');
  const thread = pin.thread && forOverlay(pin.thread);
  const content = thread
    ? html`<${ThreadPop} thread=${thread} number=${pin.number} point=${HERE} scroll=${HERE} clear=${NO_BAR}
        look=${look} actions=${ACTIONS} spotNote=${spotNote(thread, NO_SPOTS)} onClose=${noop} />`
    : html`<${ComposerPop} composer=${composerOf(state)} scroll=${HERE} clear=${NO_BAR}
        look=${look} onPost=${noop} onCancel=${noop} />`;
  return html`<${Overlay} name="pop-holder" onDrawn=${steer(state)}>${content}</${Overlay}>`;
}

const spot = (anchor) => ({ left: `${anchor.x * 100}%`, top: `${anchor.y * 100}%` });

function toneOf(pin, look) {
  return pin.thread ? pinTone(forOverlay(pin.thread), look) : 'draft';
}

export function Pins({ part }) {
  const { state, layout } = useReview();
  const look = lookOf(state, layout === 'desk' ? 'owner' : 'phone');
  return pinsOf(state)
    .filter((pin) => pin.anchor.part === part)
    .map((pin) => {
      const tone = toneOf(pin, look);
      return html`
        <span class="pin-at" key=${pin.number} style=${spot(pin.anchor)}>
          <span class="pin ${tone} ${pin.isOpen ? 'open' : ''}">
            ${pin.number}${tone === 'working' && html`<span class="typing"><i /><i /><i /></span>`}
          </span>
          ${pin.isOpen && layout === 'desk' && html`<${Popover} pin=${pin} />`}
        </span>
      `;
    });
}

const Arrow = () => html`
  <svg class="arrow" viewBox="0 0 16 18"><path d="M1.5 1.5v14l4-3.8 2.7 5.6 2.6-1.2-2.6-5.5h5.6z" /></svg>
`;

export function Cursors({ part }) {
  const { state } = useReview();
  return state.cursors
    .filter((cursor) => cursor.anchor.part === part)
    .map(
      (cursor) => html`
        <span class="pin-at" key=${cursor.name} style=${spot(cursor.anchor)}>
          <span class="cursor ${cursor.opensLeftOnPhone ? 'opens-left-on-phone' : ''}" style=${{ '--who': cursor.color }}>
            <${Arrow} />
            <span class="cursor-name">${cursor.name}</span>
            ${cursor.says && html`<span class="cursor-says">${cursor.says}</span>`}
          </span>
        </span>
      `,
    );
}
