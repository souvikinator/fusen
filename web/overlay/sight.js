import { elementOfHit, textIndex } from './anchors.js';
import { scrollBoxesTo } from './boxes.js';
import { clickAgain } from './opens.js';
import { revealElement } from './reveal.js';
import { sightOf } from './spots.js';

const SCROLLED_BY_PERSON = new Set(['auto', 'scroll']);
const SCROLLED_BY_PAGE_TOO = new Set(['auto', 'scroll', 'hidden']);
const EDGE_MARGIN = 24;
const SCROLL_TRIES = 3;

function lookFor(anchor, doc, find) {
  const hit = find(textIndex(doc));
  return hit ? { hit, ...sightOf(hit, anchor) } : null;
}

function scrollToSpot(look, overflows) {
  for (let tries = 0; tries < SCROLL_TRIES; tries++) {
    const spot = look();
    if (!spot?.isDrawn || !scrollBoxesTo(spot.lying, spot.held, { overflows, margin: EDGE_MARGIN })) {
      return;
    }
  }
}

function isSeenAfterScrolling(look) {
  if (look()?.isSeen) {
    return true;
  }
  scrollToSpot(look, SCROLLED_BY_PERSON);
  return look()?.isSeen === true;
}

function openersOf(anchor, doc, look) {
  const declared = () => {
    const spot = look();
    if (spot) {
      revealElement(elementOfHit(spot.hit));
    }
  };
  const remembered = (anchor.opens ?? []).map((selector) => () => clickAgain(doc, selector));
  return [declared, ...remembered];
}

// find looks for the comment's thing on the page as it is at that moment.
export async function bringIntoSight(anchor, doc, find, settle) {
  const look = () => lookFor(anchor, doc, find);
  if (isSeenAfterScrolling(look)) {
    return;
  }
  for (const open of openersOf(anchor, doc, look)) {
    open();
    await settle();
    if (isSeenAfterScrolling(look)) {
      return;
    }
  }
  scrollToSpot(look, SCROLLED_BY_PAGE_TOO);
}
