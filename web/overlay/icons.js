import { html } from '/_fusen/vendor/htm-preact.js';

const svg = (paths, strokeWidth = 2) =>
  html`<span class="ic"
    ><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width=${strokeWidth} stroke-linecap="round" stroke-linejoin="round">${paths}</svg></span
  >`;

export const Icon = {
  comment: () => svg(html`<path d="M4 20V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H8z" />`),
  check: () => svg(html`<path d="M5 12l5 5 9-10" />`, 2.4),
  close: () => svg(html`<path d="M6 6l12 12M18 6L6 18" />`, 2.2),
  trash: () => svg(html`<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" />`),
  moon: () => svg(html`<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5z" />`),
  sun: () =>
    svg(
      html`<circle cx="12" cy="12" r="4" /><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M18.7 5.3l-1.4 1.4M6.7 17.3l-1.4 1.4" />`,
    ),
  down: () => svg(html`<path d="M6 9l6 6 6-6" />`, 2.2),
  up: () => svg(html`<path d="M6 15l6-6 6 6" />`, 2.2),
  right: () => svg(html`<path d="M9 6l6 6-6 6" />`, 2.4),
  left: () => svg(html`<path d="M15 6l-6 6 6 6" />`, 2.4),
  grow: () => svg(html`<path d="M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7" />`),
  plus: () => svg(html`<path d="M12 5v14M5 12h14" />`, 2.2),
  search: () => svg(html`<circle cx="11" cy="11" r="6.5" /><path d="M20 20l-4.2-4.2" />`, 2.2),
  clock: () => svg(html`<circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" />`),
  folder: () => svg(html`<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />`),
  share: () =>
    svg(
      html`<circle cx="18" cy="5" r="2.5" /><circle cx="6" cy="12" r="2.5" /><circle cx="18" cy="19" r="2.5" /><path d="M8.2 10.8l7.6-4.4M8.2 13.2l7.6 4.4" />`,
    ),
  copy: () => svg(html`<rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V6a2 2 0 0 1 2-2h9" />`),
  download: () => svg(html`<path d="M12 4v11M7 10l5 5 5-5M5 20h14" />`),
  qr: () =>
    svg(
      html`<rect x="4" y="4" width="6" height="6" rx="1" /><rect x="14" y="4" width="6" height="6" rx="1" /><rect x="4" y="14" width="6" height="6" rx="1" /><path d="M14 14h2v2M20 14v.01M14 20h.01M18 18h2v2" />`,
    ),
  more: () => svg(html`<path d="M5 12h.01M12 12h.01M19 12h.01" />`, 3.2),
  person: () => svg(html`<circle cx="12" cy="8" r="4" /><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6" />`),
  spark: () => svg(html`<path d="M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2z" />`),
  lock: () => svg(html`<rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" />`),
  grip: () => svg(html`<path d="M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01" />`, 3),
  resize: () => svg(html`<path d="M20 9L9 20M20 15l-5 5" />`, 2.2),
  undo: () => svg(html`<path d="M9 14L4 9l5-5" /><path d="M4 9h10a6 6 0 0 1 0 12h-3" />`),
  update: () => svg(html`<path d="M12 15V4M7.5 8.5 12 4l4.5 4.5M5 15v3a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-3" />`),
  phone: () => svg(html`<rect x="7" y="3" width="10" height="18" rx="2" /><path d="M11 18h2" />`),
  external: () => svg(html`<path d="M7 17L17 7M8.5 7H17v8.5" />`),
};

export const LOGO = 'M2 2H22A20 20 0 0 1 2 22V16A8 8 0 0 0 10 8H2Z';

export const Logo = () =>
  html`<span class="ic logo"
    ><svg viewBox="0 0 24 24"><path d=${LOGO} /></svg></span
  >`;
