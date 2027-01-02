import { tell } from './live.js';

// The report, as the stand-in for the agent sees it. Each part of it has one edit ready, in a <template> in its place.
const frame = document.querySelector('#fusen-page');

// The edit that waits in the part of the page a comment is on, or null once it was made.
export function editAt(anchor) {
  const spot = anchor?.selector ? frame.contentDocument.querySelector(anchor.selector) : null;
  const part = spot?.closest('[data-part]');
  const ready = part?.querySelector('template');
  return ready ? { part: part.dataset.part, say: ready.dataset.say } : null;
}

// Makes the edit and has the page loaded again, like fusen does when a file changed. opened.js reads the list there.
export function makeEdit({ part }) {
  frame.dataset.edited = [frame.dataset.edited, part].filter(Boolean).join(' ');
  const loaded = new Promise((resolve) => {
    frame.addEventListener('load', resolve, { once: true });
  });
  tell('reload');
  return loaded;
}
