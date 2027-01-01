// Where the page is published, as the toolbar and the Share panel tell it. All of it is read from one answer of the
// server, /sharing, so no two places on the page can say different things about it.

import { placeTitle, plural } from './util.js';

export const isOn = (target) => target.state !== 'off';
export const isLive = (target) => target.state === 'live';

// A place that missed the latest version shows people an older one, until a publish reaches it.
export const isBehind = (target, version) => isLive(target) && target.version !== version?.number;

export const titlesOf = (targets) => targets.map((target) => placeTitle(target.name));

// placesBehind names the places people see an older version on, or is '' when every live place has the latest.
export const placesBehind = ({ version, targets }) =>
  titlesOf(targets.filter((target) => isBehind(target, version))).join(' or ');

const STUCK = {
  cloudflare: 'the Cloudflare link doesn’t work',
  wifi: 'Same wifi is paused',
};

// stuckPlace says which place is on but can't reach people: a wifi link made on another network or now at another
// address, or a Cloudflare link the Worker lost. Null when every place that is on works.
function stuckPlace(targets) {
  const target = targets.find((place) => place.state === 'paused' || place.addressChanged);
  if (!target) {
    return null;
  }
  return target.state === 'paused' ? STUCK[target.name] : `${placeTitle(target.name)} has a new address`;
}

// The page counts the parts that differ from what was published (drift), when this browser remembers those. The server
// knows for sure whether anything differs, down to a style, but not how much: so it decides, and the count adds to it.
function unpublishedCount(drift, isChanged) {
  if (isChanged === null) {
    return drift;
  }
  return isChanged ? Math.max(drift ?? 0, 1) : 0;
}

// The threads that wait for a publish: those not published yet that are open. A resolved or withdrawn one never goes
// out, unless it is opened again.
const isWaiting = (thread) => Boolean(thread.aheadOf) && thread.status !== 'resolved' && !thread.withdrawn;

// What waits to be published, as the bar, the Share button and the panel say it. unpublished counts the changes, and is
// null while nobody knows; held counts the comments.
export function waitingText({ unpublished, held }) {
  const waiting = [unpublished > 0 && plural(unpublished, 'change'), held > 0 && plural(held, 'comment')];
  return `${waiting.filter(Boolean).join(' and ')} not published`;
}

const NOT_LOADED = { version: null, changed: null, targets: [] };

// publishedNow is what the toolbar says about sharing. version is the one people see: null while nobody sees any, and
// for a place that is on without fusen having kept what went there.
export function publishedNow(sharing, drift, threads = []) {
  const { version, changed, targets } = sharing ?? NOT_LOADED;
  const isShared = targets.some((target) => isLive(target));
  return {
    isLive: isShared,
    version: isShared && version ? version.number : null,
    unpublished: unpublishedCount(drift, changed),
    behind: placesBehind({ version, targets }),
    stuck: stuckPlace(targets),
    held: isShared ? threads.filter((thread) => isWaiting(thread)).length : 0,
  };
}
