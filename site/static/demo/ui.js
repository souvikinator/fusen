import { html, render, useLayoutEffect, useRef } from '/_fusen/vendor/htm-preact.js';
import { composerModes } from '/_fusen/overlay/state.js';
import { PHONE_SHADOW, SHADOW } from '/_fusen/overlay/styles.js';

const DEMO_CSS = `
  .ui { position: absolute; inset: 0; container-type: inline-size; }
  :host(.pop-holder) .ui, :host(.solo) .ui { position: static; }
  :host(.solo) .panel { width: 100%; }
  .pop { position: relative; left: auto !important; top: auto !important; }
  .pin.draft { display: none; }
  textarea:not(:placeholder-shown) { border-color: var(--ink); }
`;

const fitToMockup = (css) => css.replaceAll('100vw', '100cqw');

const isDark = () => matchMedia('(prefers-color-scheme: dark)').matches;

export function Overlay({ name, isPhone = false, onDrawn, children }) {
  const holder = useRef();
  const ui = useRef(null);
  useLayoutEffect(() => {
    if (ui.current === null) {
      const shadow = holder.current.attachShadow({ mode: 'open' });
      shadow.innerHTML = `<style>${fitToMockup(isPhone ? PHONE_SHADOW : SHADOW)}${DEMO_CSS}</style><div class="ui"></div>`;
      ui.current = shadow.querySelector('.ui');
    }
    ui.current.dataset.theme = isDark() ? 'dark' : 'light';
    render(children, ui.current);
    onDrawn?.(ui.current);
  });
  useLayoutEffect(() => () => render(null, ui.current), []);
  return html`<div class=${name} ref=${holder} inert />`;
}

export const noop = () => null;

function typeInto(ui, text) {
  const box = ui.querySelector('textarea');
  if (box === null || box.value === text) {
    return;
  }
  box.value = text;
  box.dispatchEvent(new Event('input', { bubbles: true }));
}

const MODES = composerModes('owner', null);

function pickMode(ui, pick) {
  const caret = ui.querySelector('.caret');
  if (caret === null) {
    return;
  }
  const menu = ui.querySelector('.splitmenu');
  const isMenuShown = menu !== null;
  const wanted = menu?.querySelectorAll('[role="menuitemradio"]')[MODES.indexOf(pick.mode)];
  if (!pick.isMenuOpen && wanted?.getAttribute('aria-checked') === 'false') {
    wanted.click();
  } else if (isMenuShown !== pick.isMenuOpen) {
    caret.click();
  }
}

export const steer = (state) => (ui) => {
  typeInto(ui, state.typing);
  pickMode(ui, state.pick);
};
