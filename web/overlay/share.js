import { html, useCallback, useEffect, useRef, useState } from '/_fusen/vendor/htm-preact.js';
import { fetchFile, PAGE_API, request, SITE, STALE } from './api.js';
import { Text, Toggle, useCopy } from './components.js';
import { Icon } from './icons.js';
import { ERROR_TOAST_MS, placeTitle, plural } from './util.js';

// paused is what a place that is on but doesn't work says in its row, and stuck what the Share icon's tip says then. A
// paused wifi link has one cause and one fix, so it says what it means and offers the fix (again); a Cloudflare link
// can stop for several reasons, so the server says which in one line and the docs say what to do. notSetUp is what a
// place nobody connected yet says once its switch is pressed: until then it is only a place to share to.
const PLACES = {
  cloudflare: {
    where: 'Anyone with the link, anywhere',
    notSetUp: 'Cloudflare isn’t connected yet. Run `fusen connect cloudflare` in a terminal, then turn this on.',
    off: 'The link stops working for everyone.',
    yes: 'Turn off',
    paused: 'The link doesn’t work',
    stuck: 'the Cloudflare link doesn’t work',
  },
  wifi: {
    where: 'People on your network',
    off: 'People on your network lose the page.',
    yes: 'Turn off',
    paused: 'Paused: made on another network',
    stuck: 'Same wifi is paused',
    again: {
      line: 'It works again when you’re back on that network.',
      label: 'Share on this network',
      confirm: (version) => `Makes a link for this network, with version ${version}.`,
    },
  },
  gist: {
    where: 'Unlisted, view only',
    notSetUp: 'GitHub isn’t connected yet. Run `fusen connect gist` in a terminal, then turn this on.',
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

// The docs sections a notice can point to, by the name the server gives (help in internal/server/publish.go).
const HELP = {
  'cloudflare-problem': 'troubleshooting/#a-cloudflare-link-has-a-problem',
  'big-pages': 'sharing/#big-pages',
};

// A notice is a line about one place; one whose fix depends on the cause links to the docs that say what to do.
function Notice({ notice }) {
  const section = HELP[notice.help];
  return html`
    <p class="note warn"><${Text} text=${notice.text} />${
      section &&
      SITE &&
      html` <a class="more" href=${new URL(section, SITE).href} target="_blank" rel="noopener">Learn more</a>`
    }</p>
  `;
}

const isOn = (target) => target.state !== 'off';
const isLive = (target) => target.state === 'live';

// A place that missed the latest version shows people an older one, until a publish reaches it.
const isBehind = (target, version) => isLive(target) && target.version !== version?.number;

const titlesOf = (targets) => targets.map((target) => placeTitle(target.name));

// placesBehind names the places people see an older version on, or is '' when every live place has the latest.
export const placesBehind = (state) =>
  state ? titlesOf(state.targets.filter((target) => isBehind(target, state.version))).join(' or ') : '';

const formatDate = (iso) => {
  const date = new Date(iso);
  const day = date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  return `${day}, ${date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`;
};

// Turning a place on says the place is on; an update says it went out.
function publishedText(result, to) {
  const done = to.length > 0 ? `${placeTitle(to[0])} is on with version` : 'Published version';
  const missing = result.skipped.length > 0 ? ` · ${plural(result.skipped.length, 'reference')} left out` : '';
  return `${done} ${result.version.number}${missing}`;
}

// Some places took the version and some didn't: which, and why.
function missedText({ version, targets, missed }) {
  const took = titlesOf(targets.filter((target) => isLive(target) && !isBehind(target, version))).join(' and ');
  const reasons = missed.map(({ name, reason }) => `${placeTitle(name)}: ${reason}`).join('; ');
  return `Version ${version.number} is on ${took}, but not on ${reasons}`;
}

// The sharing state loads with the page, when Share opens, and whenever the server says a place works differently now
// (news), so an open panel and the Share icon's dot change by themselves.
function useSharingState({ isOpen, news, flash }) {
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
  useEffect(() => {
    void load();
  }, [news, load]);
  return { state, load };
}

// stuckPlace says which place is on but can't reach people: a wifi link made on another network or now at another
// address, or a Cloudflare link that expired or the Worker lost. Null when every place that is on works.
export function stuckPlace(state) {
  const target = state?.targets.find((place) => place.state === 'paused' || place.addressChanged);
  if (!target) {
    return null;
  }
  return target.state === 'paused' ? PLACES[target.name].stuck : `${placeTitle(target.name)} has a new address`;
}

// A confirm asks what its publish would send: turning a place on shares the latest version there; an update or a
// download is the page as it is now.
const askedFor = ({ name, kind }) => (kind === 'on' ? [name] : []);
const prepare = (confirm) => request('POST', `${PAGE_API}/publish/preview`, { to: askedFor(confirm) });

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

// Only a page that changed since the preview asks for a fresh look; any other refusal is told under the place.
const failedConfirm = (confirm, error) =>
  error.code === STALE ? { ...confirm, preview: null } : { name: confirm.name, kind: 'failed', reason: error.message };

function usePublish({ flash, onPublished, setConfirm }) {
  return async (preview, to, expires) => {
    try {
      const result = await request('POST', `${PAGE_API}/publish`, { checksum: preview.checksum, to, expires });
      setConfirm(null);
      await onPublished(result.version.number);
      if (result.missed.length > 0) {
        flash(missedText(result), ERROR_TOAST_MS);
        return;
      }
      flash(publishedText(result, to));
    } catch (error) {
      setConfirm((current) => current && failedConfirm(current, error));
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
const DOWNLOAD_FAILED = "Couldn't download the page";

// A confirm says what goes out. loads counts the page's loads, so when the page changes under an open confirm, the
// confirm asks again and stays true.
function useFreshConfirm({ confirm, setConfirm, loads, flash }) {
  useEffect(() => {
    let isCurrent = Boolean(confirm?.preview) && confirm.loads !== loads;
    const refresh = async () => {
      try {
        const preview = await prepare(confirm);
        if (isCurrent) {
          setConfirm((current) =>
            current?.name === confirm.name && current.kind === confirm.kind ? { ...current, preview, loads } : current,
          );
        }
      } catch (error) {
        flash(`${PREPARE_FAILED}: ${error.message}`, ERROR_TOAST_MS);
      }
    };
    if (isCurrent) {
      void refresh();
    }
    return () => {
      isCurrent = false;
    };
  }, [confirm, setConfirm, loads, flash]);
}

// The download is the copy publishing makes, for the checksum the panel showed and checked for secrets. The blob
// address that saves it is kept until the next download replaces it, or the controls go away.
function useSave() {
  const address = useRef(null);
  useEffect(
    () => () => {
      if (address.current) {
        URL.revokeObjectURL(address.current);
      }
    },
    [],
  );
  return async (preview) => {
    const file = await fetchFile(`${PAGE_API}/download?checksum=${encodeURIComponent(preview.checksum)}`);
    if (address.current) {
      URL.revokeObjectURL(address.current);
    }
    address.current = URL.createObjectURL(file);
    const link = document.createElement('a');
    link.href = address.current;
    link.download = preview.file;
    link.click();
  };
}

export function useSharing(isOpen, { news, loads, flash, onPublished, onNeedsCheck }) {
  const { state, load } = useSharingState({ isOpen, news, flash });
  const { busy, work } = useWork(load, flash);
  const [confirm, setConfirm] = useState(null);
  useFreshConfirm({ confirm, setConfirm, loads, flash });
  const publish = usePublish({ flash, onPublished, setConfirm });
  const save = useSave();
  // A place that can't be turned on says why, in place of asking what to send there.
  const ask = async (name, kind) => {
    const preview = await prepare({ name, kind });
    const place = preview.targets.find((target) => target.name === name);
    if (place.notSetUp) {
      setConfirm({ name, kind: 'setup' });
      return;
    }
    setConfirm(place.ready ? { name, kind, preview, loads } : { name, kind: 'failed', reason: place.reason });
  };
  const update = async () => {
    const asked = { name: 'update', kind: 'update' };
    const preview = await prepare(asked);
    if (preview.secrets.length > 0) {
      setConfirm({ ...asked, preview, loads });
      onNeedsCheck();
      return;
    }
    await publish(preview, []);
  };
  const download = async () => {
    const asked = { name: 'download', kind: 'download' };
    const preview = await prepare(asked);
    if (preview.secrets.length > 0) {
      setConfirm({ ...asked, preview, loads });
      return;
    }
    await save(preview);
  };
  const confirmDownload = async () => {
    await save(confirm.preview);
    setConfirm(null);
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
    askOn: (name) => work('preview', () => ask(name, 'on'), PREPARE_FAILED),
    recheck: () => work('preview', () => ask(confirm.name, confirm.kind), PREPARE_FAILED),
    turnOn: (expires) => work('on', () => publish(confirm.preview, [confirm.name], expires), "Couldn't turn it on"),
    turnOff: (name) => work('off', () => off(name), "Couldn't turn it off"),
    publishUpdate: () => work('publish', update, PUBLISH_FAILED),
    confirmUpdate: () => work('publish', () => publish(confirm.preview, []), PUBLISH_FAILED),
    download: () => work('download', download, DOWNLOAD_FAILED),
    confirmDownload: () => work('download', confirmDownload, DOWNLOAD_FAILED),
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

const ADDRESS_CHANGED =
  'Your laptop’s address on this network changed. Links you shared before use the old address. Share the new link.';

function SecretsCheck({ secrets, isChecked, onCheck }) {
  return html`
    <div class="alert">
      <b>This looks like it contains secrets:</b>
      <ul>${secrets.map((secret) => html`<li>${secret}</li>`)}</ul>
      <label><input type="checkbox" checked=${isChecked} onChange=${(event) => onCheck(event.target.checked)} /> I checked; it's fine to publish</label>
    </div>
  `;
}

// The secrets tick belongs to one copy: render it keyed by the copy's checksum, so a fresh copy asks for it again.
function CheckedActs({ preview, sharing, label, busyLabel, onConfirm }) {
  const [isChecked, setIsChecked] = useState(false);
  const isTickMissing = preview.secrets.length > 0 && !isChecked;
  return html`
    ${preview.secrets.length > 0 && html`<${SecretsCheck} secrets=${preview.secrets} isChecked=${isChecked} onCheck=${setIsChecked} />`}
    <span class="acts">
      <button class="btn ghost sm" onClick=${sharing.cancel}>Cancel</button>
      <button class="btn ink sm" disabled=${isTickMissing || sharing.busy !== null} onClick=${onConfirm}>
        ${busyLabel ?? label}</button>
    </span>
  `;
}

function TurnOnStrip({ target, sharing }) {
  const [expires, setExpires] = useState('7d');
  const { preview } = sharing.confirm;
  if (!preview) {
    return html`<div class="confirm"><span>The page changed since you looked.</span>
      <button class="btn ghost sm" onClick=${sharing.cancel}>Cancel</button>
      <button class="btn ink sm" disabled=${sharing.busy !== null} onClick=${sharing.recheck}>Check again</button></div>`;
  }
  const { again } = PLACES[target.name];
  const notices = preview.targets.find((place) => place.name === target.name)?.warnings ?? [];
  return html`
    <div class="confirm">
      <span>${again && target.state === 'paused' ? again.confirm(preview.version) : `Shares version ${preview.version} here.`}</span>
      ${notices.map((notice) => html`<${Notice} notice=${notice} />`)}
      ${
        target.expires &&
        html`<label class="expiry">Link works for <select value=${expires} onChange=${(event) => setExpires(event.target.value)}>
          ${EXPIRIES.map(([key, label]) => html`<option value=${key}>${label}</option>`)}</select></label>`
      }
      <${CheckedActs} key=${preview.checksum} preview=${preview} sharing=${sharing} label="Turn on"
        busyLabel=${sharing.busy === 'on' ? 'Turning on…' : null} onConfirm=${() => sharing.turnOn(expires)} />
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

// A place that is off only says what it is. A paused one says why it doesn't work: the reason it can't work right
// now, when there is one.
function placeNote(target) {
  const place = PLACES[target.name];
  if (target.state === 'paused') {
    return { text: target.ready ? place.paused : target.reason, isWarning: true };
  }
  return { text: target.where ? `${place.where} · ${target.where}` : place.where, isWarning: false };
}

const FailedNote = ({ sharing }) => html`<p class="note warn"><${Text} text=${sharing.confirm.reason} /></p>`;

// Nothing is broken when a place was never connected, so this one isn't red.
const SetupNote = ({ target }) => html`<p class="note"><${Text} text=${PLACES[target.name].notSetUp} /></p>`;

// What a place shows while it is asked about, by the kind of its confirm.
const ASKED = { on: TurnOnStrip, off: TurnOffStrip, failed: FailedNote, setup: SetupNote };

function LiveBody({ target, sharing, flash }) {
  // Publishing again doesn't help a place that is cut off, and its notice says what does.
  const canCatchUp = isBehind(target, sharing.state.version) && !target.cutOff;
  return html`
    ${target.addressChanged && html`<p class="note warn">${ADDRESS_CHANGED}</p>`}
    <${LinkBody} target=${target} sharing=${sharing} flash=${flash} />
    ${target.warnings.map((notice) => html`<${Notice} notice=${notice} />`)}
    ${canCatchUp && html`<p class="note warn">Still on version ${target.version}. Publish again to update it.</p>`}
  `;
}

function PlaceBody({ target, sharing, flash }) {
  if (sharing.confirm?.name === target.name) {
    const Asked = ASKED[sharing.confirm.kind];
    return html`<${Asked} target=${target} sharing=${sharing} />`;
  }
  if (target.state === 'paused') {
    return html`<${PausedBody} target=${target} sharing=${sharing} />`;
  }
  if (!isLive(target) || !target.link) {
    return null;
  }
  return html`<${LiveBody} target=${target} sharing=${sharing} flash=${flash} />`;
}

// A paused place has no working link to show: only why, and the fix when there is one fix.
function PausedBody({ target, sharing }) {
  const { again } = PLACES[target.name];
  return html`
    ${target.warnings.map((notice) => html`<${Notice} notice=${notice} />`)}
    ${
      again &&
      html`<div class="again"><p class="note">${again.line}</p>
        <button class="btn ghost sm" disabled=${sharing.busy !== null} onClick=${() => sharing.askOn(target.name)}>${again.label}</button></div>`
    }
  `;
}

function PlaceRow({ target, sharing, flash }) {
  const note = placeNote(target);
  const isTurnedOn = isOn(target);
  const toggle = () => (isTurnedOn ? sharing.askOff(target.name) : sharing.askOn(target.name));
  const hasBody =
    sharing.confirm?.name === target.name || target.state === 'paused' || (isLive(target) && Boolean(target.link));
  return html`
    <div class="place ${isTurnedOn ? 'on' : ''} ${target.state === 'paused' ? 'paused' : ''}">
      <div class="ph">
        <span class="sdot" />
        <span class="pt"><b>${placeTitle(target.name)}</b><small class=${note.isWarning ? 'warn' : ''}><${Text} text=${note.text} /></small></span>
        <${Toggle} isOn=${isTurnedOn} label=${placeTitle(target.name)} isDisabled=${sharing.busy !== null} onToggle=${toggle} />
      </div>
      ${hasBody && html`<div class="pb"><${PlaceBody} target=${target} sharing=${sharing} flash=${flash} /></div>`}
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
  if (unpublished > 0) {
    return { text: `${plural(unpublished, 'change')} not published`, hasDot: true, canPublish: true };
  }
  const behind = placesBehind(state);
  if (behind) {
    return { text: `Not on ${behind} yet`, hasDot: true, canPublish: true };
  }
  return unpublished === null
    ? { text: `Published ${formatDate(state.version.createdAt)}`, canPublish: true }
    : { text: 'Up to date', canPublish: false };
}

// Publishing an update or downloading a copy with secrets in it waits for the tick.
const SecretsConfirm = ({ sharing, label, onConfirm }) => html`
  <div class="confirm sf-check">
    <${CheckedActs} key=${sharing.confirm.preview.checksum} preview=${sharing.confirm.preview} sharing=${sharing}
      label=${label} onConfirm=${onConfirm} />
  </div>
`;

function ShareFoot({ state, unpublished, sharing }) {
  const foot = footState({ state, unpublished });
  return html`
    ${sharing.confirm?.kind === 'update' && sharing.confirm.preview && html`<${SecretsConfirm} sharing=${sharing} label="Publish" onConfirm=${sharing.confirmUpdate} />`}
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
  const cloudflare = state?.targets.find((target) => target.name === 'cloudflare');
  return html`
    <div class="card panel sharep" role="dialog" aria-label="Share">
      <div class="panel-head"><b>Share</b>
        <button class="hb" data-tip="Download the HTML" aria-label="Download the HTML" disabled=${sharing.busy !== null}
          onClick=${sharing.download}><${Icon.download} /></button>
        <button class="hb" data-tip="Close" aria-label="Close" onClick=${onClose}><${Icon.close} /></button>
      </div>
      ${sharing.confirm?.kind === 'download' && sharing.confirm.preview && html`<${SecretsConfirm} sharing=${sharing} label="Download" onConfirm=${sharing.confirmDownload} />`}
      ${state === null && html`<p class="empty">Loading…</p>`}
      ${
        state &&
        html`<div class="sbody">
          <div class="grp">People</div>
          <div class="places">${state.targets.map((target) => html`<${PlaceRow} key=${target.name} target=${target} sharing=${sharing} flash=${flash} />`)}</div>
          ${cloudflare && html`<div class="grp">You</div><div class="places"><${PhoneRow} cloudflare=${cloudflare} sharing=${sharing} /></div>`}
        </div>
        <${ShareFoot} state=${state} unpublished=${unpublished} sharing=${sharing} />`
      }
    </div>
  `;
}
