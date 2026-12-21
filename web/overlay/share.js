import { html, useCallback, useEffect, useState } from '/_fusen/vendor/htm-preact.js';
import { PAGE_API, request } from './api.js';
import { Toggle, useCopy } from './components.js';
import { Icon } from './icons.js';
import { ERROR_TOAST_MS, placeTitle, plural } from './util.js';

const PLACES = {
  cloudflare: {
    where: 'Anyone with the link, anywhere',
    notSetUp: 'Not set up. Run `fusen connect cloudflare` once.',
    off: 'The link stops working for everyone.',
    yes: 'Turn off',
  },
  wifi: {
    where: 'People on your network',
    off: 'People on your network lose the page.',
    yes: 'Turn off',
  },
  gist: {
    where: 'Unlisted, view only',
    off: 'Deletes the gist from GitHub.',
    yes: 'Delete the gist',
  },
};

const EXPIRIES = [
  ['1d', '1 day'],
  ['7d', '7 days'],
  ['30d', '30 days'],
  ['never', 'Never'],
];

const Text = ({ text }) => text.split('`').map((part, index) => (index % 2 === 1 ? html`<code>${part}</code>` : part));

const isOn = (target) => target.state !== 'off';
const isLive = (target) => target.state === 'live';

const formatDate = (iso) => {
  const date = new Date(iso);
  const day = date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  return `${day}, ${date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`;
};

function publishedText(result) {
  const missing = result.skipped.length > 0 ? ` · ${plural(result.skipped.length, 'reference')} left out` : '';
  return `Published version ${result.version.number}${missing}`;
}

function useSharingState(isOpen, flash) {
  const [state, setState] = useState(null);
  const load = useCallback(async () => {
    try {
      setState(await request('GET', `${PAGE_API}/sharing`));
    } catch (error) {
      flash(`Couldn't load sharing: ${error.message}`, ERROR_TOAST_MS);
    }
  }, [flash]);
  useEffect(() => {
    if (isOpen) {
      void load();
    }
  }, [isOpen, load]);
  return { state, load };
}

const prepare = () => request('POST', `${PAGE_API}/publish/preview`);

function useWork(load, flash) {
  const [busy, setBusy] = useState(null);
  const work = async (label, task, failure) => {
    setBusy(label);
    try {
      await task();
      await load();
    } catch (error) {
      flash(`${failure}: ${error.message}`, ERROR_TOAST_MS);
    } finally {
      setBusy(null);
    }
  };
  return { busy, work };
}

function usePublish({ flash, onPublished, setConfirm }) {
  return async (preview, to, expires) => {
    try {
      const result = await request('POST', `${PAGE_API}/publish`, { checksum: preview.checksum, to, expires });
      setConfirm(null);
      await onPublished(result.version.number);
      flash(publishedText(result));
    } catch (error) {
      if (error.status === 409) {
        setConfirm((current) => current && { ...current, preview: null });
      }
      throw error;
    }
  };
}

async function takeDown(name, flash) {
  await request('DELETE', `${PAGE_API}/publish/${name}`);
  flash(name === 'gist' ? 'Gist deleted from GitHub' : 'Link turned off');
}

async function changeExpiry(name, expires, flash) {
  await request('PATCH', `${PAGE_API}/publish/${name}`, { expires });
  flash('Link expiry changed');
}

const PREPARE_FAILED = "Couldn't prepare the copy";
const PUBLISH_FAILED = "Couldn't publish";

export function useSharing(isOpen, { flash, onPublished, onNeedsCheck }) {
  const { state, load } = useSharingState(isOpen, flash);
  const { busy, work } = useWork(load, flash);
  const [confirm, setConfirm] = useState(null);
  const publish = usePublish({ flash, onPublished, setConfirm });
  const update = async () => {
    const preview = await prepare();
    if (preview.secrets.length > 0) {
      setConfirm({ name: 'update', kind: 'update', preview });
      onNeedsCheck();
      return;
    }
    await publish(preview, []);
  };
  const off = async (name) => {
    await takeDown(name, flash);
    setConfirm(null);
  };
  return {
    state,
    busy,
    confirm,
    cancel: () => setConfirm(null),
    askOff: (name) => setConfirm({ name, kind: 'off' }),
    askOn: (name) =>
      work('preview', async () => setConfirm({ name, kind: 'on', preview: await prepare() }), PREPARE_FAILED),
    recheck: () => work('preview', async () => setConfirm({ ...confirm, preview: await prepare() }), PREPARE_FAILED),
    turnOn: (expires) => work('publish', () => publish(confirm.preview, [confirm.name], expires), PUBLISH_FAILED),
    turnOff: (name) => work('off', () => off(name), "Couldn't turn it off"),
    publishUpdate: () => work('publish', update, PUBLISH_FAILED),
    confirmUpdate: () => work('publish', () => publish(confirm.preview, []), PUBLISH_FAILED),
    changeExpiry: (name, expires) =>
      work('expiry', () => changeExpiry(name, expires, flash), "Couldn't change the expiry"),
    phoneOn: () => work('phone', () => request('POST', `${PAGE_API}/phone`), "Couldn't make a phone code"),
    phoneOff: () => work('phone', () => request('DELETE', `${PAGE_API}/phone`), "Couldn't turn the phone code off"),
  };
}

const QUIET_ZONE = 4;

function QRCode({ rows }) {
  const size = rows.length + QUIET_ZONE * 2;
  const path = rows
    .flatMap((row, y) =>
      [...row].map((cell, x) => (cell === '1' ? `M${x + QUIET_ZONE} ${y + QUIET_ZONE}h1v1h-1z` : '')),
    )
    .join('');
  return html`
    <svg class="qr" viewBox="0 0 ${size} ${size}" role="img" aria-label="QR code" shape-rendering="crispEdges">
      <rect width=${size} height=${size} fill="#fff" />
      <path d=${path} fill="#000" />
    </svg>
  `;
}

function CopyButton({ link, flash }) {
  const [status, copy] = useCopy(() => flash('Copy the link from the box'));
  return html`<button class="btn ghost" onClick=${() => void copy(link)}>${status === 'copied' ? html`<${Icon.check} />Copied` : html`<${Icon.copy} />Copy`}</button>`;
}

function ExpiryLine({ target, isBusy, onChange }) {
  const text = target.expiresAt ? `Works until ${formatDate(target.expiresAt)}` : 'Never stops working';
  return html`
    <div class="meta">
      <span>${text}</span>
      <select value="" aria-label="Change how long the link works" disabled=${isBusy}
        onChange=${(event) => event.target.value && onChange(event.target.value)}>
        <option value="">Change</option>
        ${EXPIRIES.map(([key, label]) => html`<option value=${key}>${label}</option>`)}
      </select>
    </div>
  `;
}

function LinkBody({ target, sharing, flash }) {
  const [isQrShown, setIsQrShown] = useState(false);
  return html`
    <div class="linkrow">
      <input readonly value=${target.link} aria-label="Link" onFocus=${(event) => event.target.select()} />
      <${CopyButton} link=${target.link} flash=${flash} />
      ${
        target.qr &&
        html`<button class="btn ghost sq ${isQrShown ? 'pressed' : ''}" data-tip="QR code" aria-label="QR code" aria-pressed=${isQrShown}
          onClick=${() => setIsQrShown(!isQrShown)}><${Icon.qr} /></button>`
      }
    </div>
    ${isQrShown && target.qr && html`<div class="qrrow"><${QRCode} rows=${target.qr} /><span>Scan with a phone camera to open the link.</span></div>`}
    ${target.expires && html`<${ExpiryLine} target=${target} isBusy=${sharing.busy !== null} onChange=${(expires) => sharing.changeExpiry(target.name, expires)} />`}
  `;
}

// A shared copy leaves frames of local pages empty, and says so before and after it goes out.
const LeftOut = ({ frames }) =>
  frames.map((frame) => html`<p class="note warn">${frame} won’t be on the shared page</p>`);

function SecretsCheck({ secrets, isChecked, onCheck }) {
  return html`
    <div class="alert">
      <b>This looks like it contains secrets:</b>
      <ul>${secrets.map((secret) => html`<li>${secret}</li>`)}</ul>
      <label><input type="checkbox" checked=${isChecked} onChange=${(event) => onCheck(event.target.checked)} /> I checked; it's fine to publish</label>
    </div>
  `;
}

function onText({ targets, name, version, current }) {
  const others = targets
    .filter((target) => version !== current && isLive(target) && target.name !== name)
    .map((target) => placeTitle(target.name));
  const also = others.length > 0 ? ` ${others.join(' and ')} gets it too.` : '';
  return `Publishes version ${version} here.${also}`;
}

function TurnOnStrip({ target, targets, current, sharing }) {
  const [expires, setExpires] = useState('7d');
  const [isChecked, setIsChecked] = useState(false);
  const { preview } = sharing.confirm;
  if (!preview) {
    return html`<div class="confirm"><span>The page changed since you looked.</span>
      <button class="btn ghost sm" onClick=${sharing.cancel}>Cancel</button>
      <button class="btn ink sm" disabled=${sharing.busy !== null} onClick=${sharing.recheck}>Check again</button></div>`;
  }
  const isTickMissing = preview.secrets.length > 0 && !isChecked;
  return html`
    <div class="confirm">
      <span>${onText({ targets, name: target.name, version: preview.version, current })}</span>
      <${LeftOut} frames=${preview.leftOut} />
      ${
        target.expires &&
        html`<label class="expiry">Link works for <select value=${expires} onChange=${(event) => setExpires(event.target.value)}>
          ${EXPIRIES.map(([key, label]) => html`<option value=${key}>${label}</option>`)}</select></label>`
      }
      ${preview.secrets.length > 0 && html`<${SecretsCheck} secrets=${preview.secrets} isChecked=${isChecked} onCheck=${setIsChecked} />`}
      <span class="acts">
        <button class="btn ghost sm" onClick=${sharing.cancel}>Cancel</button>
        <button class="btn ink sm" disabled=${isTickMissing || sharing.busy !== null} onClick=${() => sharing.turnOn(expires)}>
          ${sharing.busy === 'publish' ? 'Publishing…' : 'Publish'}</button>
      </span>
    </div>
  `;
}

const TurnOffStrip = ({ target, sharing }) => html`
  <div class="confirm off">
    <span>${PLACES[target.name].off}</span>
    <span class="acts">
      <button class="btn ghost sm" onClick=${sharing.cancel}>Cancel</button>
      <button class="btn danger sm" disabled=${sharing.busy !== null} onClick=${() => sharing.turnOff(target.name)}>${PLACES[target.name].yes}</button>
    </span>
  </div>
`;

function placeNote(target) {
  const place = PLACES[target.name];
  if (target.notSetUp) {
    return { text: place.notSetUp, isWarning: false };
  }
  if (!target.ready) {
    return { text: target.reason, isWarning: true };
  }
  if (target.state === 'paused') {
    return { text: 'Paused: you are on another network', isWarning: true };
  }
  return { text: target.where ? `${place.where} · ${target.where}` : place.where, isWarning: false };
}

function PlaceBody({ target, targets, current, leftOut, sharing, flash }) {
  const asked = sharing.confirm?.name === target.name ? sharing.confirm.kind : null;
  if (asked === 'on') {
    return html`<${TurnOnStrip} key=${sharing.confirm.preview?.checksum} target=${target} targets=${targets} current=${current} sharing=${sharing} />`;
  }
  if (asked === 'off') {
    return html`<${TurnOffStrip} target=${target} sharing=${sharing} />`;
  }
  if (!isLive(target) || !target.link) {
    return null;
  }
  return html`
    <${LinkBody} target=${target} sharing=${sharing} flash=${flash} />
    <${LeftOut} frames=${leftOut} />
    ${target.warnings.map((warning) => html`<p class="note warn">${warning}</p>`)}
  `;
}

function PlaceRow({ target, targets, current, leftOut, sharing, flash }) {
  const note = placeNote(target);
  const isTurnedOn = isOn(target);
  const canTurnOn = target.ready && !target.notSetUp;
  const toggle = () => (isTurnedOn ? sharing.askOff(target.name) : sharing.askOn(target.name));
  const hasBody = sharing.confirm?.name === target.name || (isLive(target) && Boolean(target.link));
  return html`
    <div class="place ${isTurnedOn ? 'on' : ''}">
      <div class="ph">
        <span class="sdot" />
        <span class="pt"><b>${placeTitle(target.name)}</b><small class=${note.isWarning ? 'warn' : ''}><${Text} text=${note.text} /></small></span>
        <${Toggle} isOn=${isTurnedOn} label=${placeTitle(target.name)} isDisabled=${sharing.busy !== null || (!isTurnedOn && !canTurnOn)} onToggle=${toggle} />
      </div>
      ${hasBody && html`<div class="pb"><${PlaceBody} target=${target} targets=${targets} current=${current} leftOut=${leftOut} sharing=${sharing} flash=${flash} /></div>`}
    </div>
  `;
}

function PhoneRow({ cloudflare, sharing }) {
  const canUse = isLive(cloudflare) && cloudflare.ready;
  const isPhoneOn = Boolean(cloudflare.phone);
  const isBusy = sharing.busy !== null;
  return html`
    <div class="place ${isPhoneOn ? 'on' : ''}">
      <div class="ph">
        <span class="pic"><${Icon.phone} /></span>
        <span class="pt"><b>On my phone</b><small>${canUse ? 'Only you' : 'Turn on Cloudflare first'}</small></span>
        <${Toggle} isOn=${isPhoneOn} label="On my phone" isDisabled=${isBusy || (!isPhoneOn && !canUse)}
          onToggle=${isPhoneOn ? sharing.phoneOff : sharing.phoneOn} />
      </div>
      ${
        isPhoneOn &&
        html`<div class="pb"><div class="qrrow"><${QRCode} rows=${cloudflare.phoneQr} />
          <span>Opens this page as you, with Resolve and Ask agent. Works on the first phone that scans it, so keep it to yourself.
            <button class="btn ghost sm" disabled=${isBusy} onClick=${sharing.phoneOn}>New code</button></span></div></div>`
      }
    </div>
  `;
}

function footState({ state, unpublished }) {
  if (!state.version) {
    return { text: 'Turn on a place to share it', canPublish: false };
  }
  if (state.targets.every((target) => !isLive(target))) {
    return { text: 'Not shared anywhere', canPublish: false };
  }
  if (unpublished === null) {
    return { text: `Published ${formatDate(state.version.createdAt)}`, canPublish: true };
  }
  return unpublished > 0
    ? { text: `${plural(unpublished, 'change')} not published`, hasDot: true, canPublish: true }
    : { text: 'Up to date', canPublish: false };
}

function UpdateCheck({ sharing }) {
  const [isChecked, setIsChecked] = useState(false);
  return html`
    <div class="confirm sf-check">
      <${SecretsCheck} secrets=${sharing.confirm.preview.secrets} isChecked=${isChecked} onCheck=${setIsChecked} />
      <span class="acts">
        <button class="btn ghost sm" onClick=${sharing.cancel}>Cancel</button>
        <button class="btn ink sm" disabled=${!isChecked || sharing.busy !== null} onClick=${sharing.confirmUpdate}>Publish</button>
      </span>
    </div>
  `;
}

function ShareFoot({ state, unpublished, sharing }) {
  const foot = footState({ state, unpublished });
  return html`
    ${sharing.confirm?.kind === 'update' && sharing.confirm.preview && html`<${UpdateCheck} sharing=${sharing} />`}
    <div class="sf">
      <span class="ver"><b>${state.version ? `Version ${state.version.number}` : 'Not published yet'}</b>
        <small>${foot.hasDot && html`<span class="pdot" />`}${foot.text}</small></span>
      ${
        state.version &&
        html`<button class="btn ink" disabled=${!foot.canPublish || sharing.busy !== null} onClick=${sharing.publishUpdate}>
          ${sharing.busy === 'publish' ? 'Publishing…' : 'Publish update'}</button>`
      }
    </div>
  `;
}

export function SharePanel({ sharing, unpublished, flash, onClose }) {
  const { state } = sharing;
  const current = state?.version?.number;
  const cloudflare = state?.targets.find((target) => target.name === 'cloudflare');
  return html`
    <div class="card panel sharep" role="dialog" aria-label="Share">
      <div class="panel-head"><b>Share</b>
        <a class="hb" href=${`${PAGE_API}/download`} download data-tip="Download the HTML" aria-label="Download the HTML"><${Icon.download} /></a>
        <button class="hb" data-tip="Close" aria-label="Close" onClick=${onClose}><${Icon.close} /></button>
      </div>
      ${state === null && html`<p class="empty">Loading…</p>`}
      ${
        state &&
        html`<div class="sbody">
          <div class="grp">People</div>
          <div class="places">${state.targets.map((target) => html`<${PlaceRow} key=${target.name} target=${target} targets=${state.targets} current=${current} leftOut=${state.version?.leftOut ?? []} sharing=${sharing} flash=${flash} />`)}</div>
          ${cloudflare && html`<div class="grp">You</div><div class="places"><${PhoneRow} cloudflare=${cloudflare} sharing=${sharing} /></div>`}
        </div>
        <${ShareFoot} state=${state} unpublished=${unpublished} sharing=${sharing} />`
      }
    </div>
  `;
}
