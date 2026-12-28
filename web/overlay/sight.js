import { elementOfHit, textIndex } from './anchors.js';
import { scrollBoxesTo } from './boxes.js';
import { clickAgain } from './opens.js';
import { revealElement } from './reveal.js';
import { findSpot, sightOf } from './spots.js';

const SCROLLED_BY_PERSON = new Set(['auto', 'scroll']);
const SCROLLED_BY_PAGE_TOO = new Set(['auto', 'scroll', 'hidden']);
const EDGE_MARGIN = 24;
const SCROLL_TRIES = 3;

function lookFor(anchor, doc) {
  const hit = findSpot(anchor, textIndex(doc));
  return hit ? { hit, ...sightOf(hit, anchor) } : null;
}

function scrollToSpot(anchor, doc, overflows) {
  for (let tries = 0; tries < SCROLL_TRIES; tries++) {
    const spot = lookFor(anchor, doc);
    if (!spot?.isDrawn || !scrollBoxesTo(spot.lying, spot.held, { overflows, margin: EDGE_MARGIN })) {
      return;
    }
  }
}

function isSeenAfterScrolling(anchor, doc) {
  if (lookFor(anchor, doc)?.isSeen) {
    return true;
  }
  scrollToSpot(anchor, doc, SCROLLED_BY_PERSON);
  return lookFor(anchor, doc)?.isSeen === true;
}

function openersOf(anchor, doc) {
  const declared = () => {
    const spot = lookFor(anchor, doc);
    if (spot) {
      revealElement(elementOfHit(spot.hit));
    }
  };
  const remembered = (anchor.opens ?? []).map((selector) => () => clickAgain(doc, selector));
  return [declared, ...remembered];
}

export async function bringIntoSight(anchor, doc, settle) {
  if (isSeenAfterScrolling(anchor, doc)) {
    return;
  }
  for (const open of openersOf(anchor, doc)) {
    open();
    await settle();
    if (isSeenAfterScrolling(anchor, doc)) {
      return;
    }
  }
  scrollToSpot(anchor, doc, SCROLLED_BY_PAGE_TOO);
}
