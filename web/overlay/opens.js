// Remembers which controls the person clicked to see a part of the page, such as a tab that doesn't say which panel it
// opens, so a comment on that part can open it again. reveal.js handles what the page declares.
import { cssPath, elementOfHit, isShown, queryOrNull } from './anchors.js';

const CONTROL = 'button:not([type=submit]), [role=tab], [aria-controls], [aria-expanded], a[href^="#"]';
const KEEP = 4;
const recent = new WeakMap();

const nextFrame = (win) =>
  new Promise((resolve) => {
    win.requestAnimationFrame(() => {
      win.setTimeout(resolve, 0);
    });
  });

export const controlOf = (target) => target.closest?.(CONTROL) ?? null;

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

// Clicks the remembered controls, in the order the person did, until the hit shows.
export async function openAgain(hit, opens) {
  const doc = elementOfHit(hit).ownerDocument;
  for (const selector of opens) {
    if (isShown(hit)) {
      return;
    }
    const control = queryOrNull(doc, selector);
    if (!control?.matches(CONTROL) || !control.checkVisibility()) {
      continue;
    }
    control.click();
    await nextFrame(doc.defaultView);
  }
}
