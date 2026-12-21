import { cssPath, queryOrNull } from './anchors.js';

const PAGE = { doc: document, frame: '', element: null, offset: () => ({ x: 0, y: 0 }) };

function frameView(frame) {
  const doc = frame.contentDocument;
  if (!doc?.body) {
    return null;
  }
  const offset = () => {
    const rect = frame.getBoundingClientRect();
    return { x: rect.left + frame.clientLeft, y: rect.top + frame.clientTop };
  };
  return { doc, frame: cssPath(frame), element: frame, offset };
}

const pageFrames = () => [...document.querySelectorAll('iframe')];

export const allViews = () => [PAGE, ...pageFrames().map((frame) => frameView(frame))].filter(Boolean);

export function viewFor(frame) {
  if (!frame) {
    return PAGE;
  }
  const element = queryOrNull(document, frame);
  return element?.tagName === 'IFRAME' ? frameView(element) : null;
}

export const viewOf = (doc) => (doc === document ? PAGE : frameView(doc.defaultView.frameElement));

export function watchFrames(onFrame) {
  const watched = new WeakSet();
  const seen = new WeakSet();
  const take = (frame) => {
    const doc = frame.contentDocument;
    if (!doc?.body || seen.has(doc)) {
      return;
    }
    seen.add(doc);
    onFrame(doc);
  };
  const watchAll = () => {
    for (const frame of pageFrames()) {
      if (!watched.has(frame)) {
        watched.add(frame);
        frame.addEventListener('load', () => take(frame));
      }
      take(frame);
    }
  };
  watchAll();
  new MutationObserver(watchAll).observe(document.body, { childList: true, subtree: true });
}
