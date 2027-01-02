// In place of the tabs the teammates commented in: what such a tab says of a click, taken with the comment layer's own code
// on the report as it is shown.
import { remember } from '/_fusen/overlay/again.js';
import { textIndex } from '/_fusen/overlay/anchors.js';
import { writtenBy } from '/_fusen/overlay/changes.js';
import { spotAt } from '/_fusen/overlay/spots.js';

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

// What a click makes of a comment: where it points, and how its thing is remembered. It is null when the report has no such
// thing anymore.
export async function clicked({ selector, x, y }) {
  await opened();
  const report = frame.contentDocument;
  const element = report.querySelector(selector);
  if (!element) {
    return null;
  }
  const box = element.getBoundingClientRect();
  const point = { x: box.left + x * box.width, y: box.top + y * box.height };
  const file = report.querySelector(PROBE).dataset.fusenFile;
  const taken = remember({ element }, point, textIndex(report), { file, isWritten: writtenBy(report, []) });
  return taken && { ...taken, anchor: spotAt(element, point.x, point.y, { doc: report, frame: null }) };
}
