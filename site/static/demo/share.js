import { html } from '/_fusen/vendor/htm-preact.js';
import { SharePanel } from '/_fusen/overlay/share.js';
import { noop, Overlay } from './ui.js';

const WIFI_LINK = 'http://192.168.1.136:4788/s/k3v9x2mq7d';

const QR_SIZE = 25;
const MODULUS = 2_147_483_647;

function seedOf(text) {
  let seed = 7;
  for (const char of text) {
    seed = (seed * 31 + char.codePointAt(0)) % (MODULUS - 1);
  }
  return seed + 1;
}

function finderCell(x, y, [left, top]) {
  const distance = Math.max(Math.abs(x - left - 3), Math.abs(y - top - 3));
  if (distance > 4) {
    return null;
  }
  return distance === 3 || distance <= 1 ? 'dark' : 'light';
}

const FINDERS = [
  [0, 0],
  [QR_SIZE - 7, 0],
  [0, QR_SIZE - 7],
];

const cornerCell = (x, y) => FINDERS.map((corner) => finderCell(x, y, corner)).find((cell) => cell !== null) ?? null;

function qrRows(text) {
  let seed = seedOf(text);
  return Array.from({ length: QR_SIZE }, (_, y) =>
    Array.from({ length: QR_SIZE }, (__, x) => {
      seed = (seed * 48_271) % MODULUS;
      const corner = cornerCell(x, y);
      const isDark = corner === null ? seed < MODULUS / 2 : corner === 'dark';
      return isDark ? '1' : '0';
    }).join(''),
  );
}

const OFF = { expires: false, ready: true, state: 'off', warnings: [] };

const SHARING = {
  state: {
    version: { number: 1, createdAt: new Date().toISOString() },
    targets: [
      {
        ...OFF,
        name: 'wifi',
        expires: true,
        state: 'live',
        version: 1,
        link: WIFI_LINK,
        qr: qrRows(WIFI_LINK),
        expiresAt: new Date(Date.now() + 7 * 24 * 3_600_000).toISOString(),
      },
      { ...OFF, name: 'cloudflare', expires: true, notSetUp: true },
      { ...OFF, name: 'gist', where: '@you' },
    ],
  },
  busy: null,
  confirm: null,
  cancel: noop,
  askOff: noop,
  askOn: noop,
  recheck: noop,
  turnOn: noop,
  turnOff: noop,
  publishUpdate: noop,
  confirmUpdate: noop,
  changeExpiry: noop,
  phoneOn: noop,
  phoneOff: noop,
};

export const ShareDemo = () =>
  html`<${SharePanel} sharing=${SHARING} unpublished=${0} flash=${noop} onClose=${noop} />`;

export function showQr(ui) {
  const button = ui.querySelector('button[aria-label="QR code"][aria-pressed="false"]');
  button?.click();
}

export const SharePanelStage = () => html`
  <${Overlay} name="chrome solo" isPhone onDrawn=${showQr}><${ShareDemo} /></${Overlay}>
`;
