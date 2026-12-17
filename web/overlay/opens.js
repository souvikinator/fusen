import { cssPath, isShown, queryOrNull } from './anchors.js';

const CONTROL = 'button:not([type=submit]), [role=tab], [aria-controls], [aria-expanded], a[href^="#"]';
const KEEP = 4;
const recent = new WeakMap();
const replaying = new Set();

const nextFrame = (win) =>
  new Promise((resolve) => {
    win.requestAnimationFrame(() => {
      win.setTimeout(resolve, 0);
    });
  });

export const controlOf = (target) => target.closest?.(CONTROL) ?? null;

// True while uncover() clicks a control itself, so the probe doesn't treat it as the reader's click.
export const isReplay = (target) => [...replaying].some((control) => control.contains(target));

// The elements a click changed that are on screen now: what it showed, not what it hid.
function shownBy(records, doc) {
  const shown = new Set();
  for (const { target, attributeName } of records) {
    const isOurs = attributeName?.startsWith('data-fusen');
    const isPage = target === doc.body || target === doc.documentElement;
    if (!isOurs && !isPage && target.getClientRects().length > 0) {
      shown.add(target);
    }
  }
  return shown;
}

export async function watchOpen(control) {
  const doc = control.ownerDocument;
  const records = [];
  const observer = new MutationObserver((batch) => {
    records.push(...batch);
  });
  observer.observe(doc.body, { attributes: true, childList: true, subtree: true });
  await nextFrame(doc.defaultView);
  records.push(...observer.takeRecords());
  observer.disconnect();
  const touched = shownBy(records, doc);
  if (touched.size === 0) {
    return;
  }
  const selector = cssPath(control);
  const earlier = (recent.get(doc) ?? []).filter((open) => open.selector !== selector);
  recent.set(doc, [...earlier, { selector, touched }].slice(-KEEP));
}

export function opensFor(node) {
  const opens = (recent.get(node.ownerDocument) ?? [])
    .filter(({ touched }) => [...touched].some((element) => element.contains(node)))
    .map(({ selector }) => selector);
  return opens.length > 0 ? { opens } : {};
}

function openDetails(node) {
  for (let element = node.parentElement; element; element = element.parentElement) {
    if (element.tagName === 'DETAILS' && !element.open) {
      element.open = true;
    }
  }
}

function press(control) {
  replaying.add(control);
  try {
    control.click();
  } finally {
    replaying.delete(control);
  }
}

// Opens closed <details> around the hit, then clicks the remembered controls until the hit shows.
export async function revealHit(hit, opens, doc) {
  openDetails(hit.range?.startContainer ?? hit.element);
  for (const selector of opens) {
    if (isShown(hit)) {
      return;
    }
    const control = queryOrNull(doc, selector);
    if (!control?.matches(CONTROL) || control.getClientRects().length === 0) {
      continue;
    }
    press(control);
    await nextFrame(doc.defaultView);
  }
}
