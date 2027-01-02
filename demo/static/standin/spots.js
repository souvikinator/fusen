// In place of the tabs the teammates commented in: what such a tab remembers of the thing under a click, taken with the
// comment layer's own code on the report as it is shown.
import { remember } from '/_fusen/overlay/again.js';
import { textIndex } from '/_fusen/overlay/anchors.js';
import { writtenBy } from '/_fusen/overlay/changes.js';

const frame = document.querySelector('#fusen-page');
const PROBE = 'script[data-fusen-probe]';

// The report has its probe once it has loaded: opened.js adds it last.
const opened = () =>
  new Promise((resolve) => {
    if (frame.contentDocument?.readyState === 'complete' && frame.contentDocument.querySelector(PROBE)) {
      resolve();
    } else {
      frame.addEventListener('load', resolve, { once: true });
    }
  });

// The place of what a comment was made on, or null when the report has no such thing anymore.
export async function remembered({ selector, x, y }) {
  await opened();
  const report = frame.contentDocument;
  const element = report.querySelector(selector);
  if (!element) {
    return null;
  }
  const box = element.getBoundingClientRect();
  const point = { x: box.left + x * box.width, y: box.top + y * box.height };
  const file = report.querySelector(PROBE).dataset.fusenFile;
  return remember({ element }, point, textIndex(report), { file, isWritten: writtenBy(report, []) });
}
