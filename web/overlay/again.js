// Finds a comment's thing again on a page that changed, by comparing what the page says now with what it said then. Each
// step only narrows down what the step before left: the same words, the same text around them, the same element, the
// same order among equals. Nothing is scored.
import { elementOf, placeOf, queryOrNull } from './anchors.js';
import limits from './limits.js';
import {
  commonElement,
  isIn,
  isReading,
  isWithin,
  letters,
  placeIn,
  rangeIn,
  readingFrom,
  readingOf,
  spanOf,
} from './reading.js';

const REACH = 5;
const WORDS = new Intl.Segmenter(undefined, { granularity: 'word' });

const isAtLeastHalf = (some, all) => some * 2 >= all;
const squash = (text) => text.replaceAll(/\s+/g, '');
const isShown = (element) => element.checkVisibility() && element.getClientRects().length > 0;

const pieceAt = (reading, place) =>
  reading.starts.findLastIndex((start, at) => start <= place && !reading.pieces[at].isBlank);

function placesOfText(text, reading, isQuote) {
  const places = [];
  for (let start = reading.text.indexOf(text); start !== -1; start = reading.text.indexOf(text, start + 1)) {
    const end = start + text.length;
    const from = pieceAt(reading, start);
    const last = pieceAt(reading, end - 1);
    const isAllOfThem =
      reading.starts[from] === start && reading.starts[last] + reading.pieces[last].key.length === end;
    if (isQuote || isAllOfThem) {
      places.push({ from, to: last + 1, start, end });
    }
  }
  return places;
}

const placesOfBlanks = (keys, reading) =>
  (reading.times.get(keys[0]) ?? [])
    .filter((from) => keys.every((key, step) => reading.pieces[from + step]?.key === key))
    .map((from) => ({ from, to: from + keys.length }));

// What a thing says: the words of its pieces, joined. A thing without words says nothing.
const ownWordsOf = ({ pieces }, { from, to }) =>
  pieces
    .slice(from, to)
    .filter(({ isBlank }) => !isBlank)
    .map(({ key }) => key)
    .join('');

function placesOf(memory, old, reading) {
  const own = ownWordsOf(old, memory);
  return own === ''
    ? placesOfBlanks(
        old.pieces.slice(memory.from, memory.to).map(({ key }) => key),
        reading,
      )
    : placesOfText(memory.quote ?? own, reading, memory.quote !== null);
}

// What is there once in both is the same thing.
function stayed(old, now, at) {
  const [then, there] = [old, now].map((reading) => reading.times.get(old.pieces[at].key) ?? []);
  return then.length === 1 && there.length === 1 ? there[0] : null;
}

// The first place in a list from which a test holds, where it holds for all that follow: the list's length if for none.
function firstWhere(list, holds) {
  let [low, high] = [0, list.length];
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (holds(list[middle])) {
      high = middle;
    } else {
      low = middle + 1;
    }
  }
  return low;
}

// The pieces that stayed where they stood: of those that are there once in both, the longest run that is in the same
// order now as it was. What was moved is not in it, a part that was moved past a longer one no more than a single line.
function stayedInOrder(old, now) {
  const both = old.pieces
    .keys()
    .map((was) => ({ was, is: stayed(old, now, was) }))
    .filter(({ is }) => is !== null)
    .toArray();
  // Of the runs of each length, the last piece of the one that ends earliest on the page now: they stand in the order
  // of their lengths. And for each piece, the one before it in its run.
  const ends = [];
  const previous = [];
  for (const [at, { is }] of both.entries()) {
    const length = firstWhere(ends, (end) => both[end].is > is);
    previous.push(length === 0 ? null : ends[length - 1]);
    ends[length] = at;
  }
  const kept = new Map();
  for (let at = ends.at(-1) ?? null; at !== null; at = previous[at]) {
    kept.set(both[at].was, both[at].is);
  }
  return kept;
}

// whereNow tells where a piece of the old reading is now, or null for one that doesn't count as still there.
function nearestStill(old, now, { first, step }, whereNow) {
  for (let at = first; at >= 0 && at < old.pieces.length; at += step) {
    const is = whereNow(at);
    if (is !== null) {
      return { was: at, is };
    }
  }
  return step < 0 ? { was: -1, is: -1, isEdge: true } : { was: old.pieces.length, is: now.pieces.length, isEdge: true };
}

function stretchAround(memory, old, now, whereNow) {
  const before = nearestStill(old, now, { first: memory.from - 1, step: -1 }, whereNow);
  const after = nearestStill(old, now, { first: memory.to, step: 1 }, whereNow);
  const isInOrder = before.is < after.is;
  return {
    before,
    after,
    was: isInOrder ? { from: before.was + 1, to: after.was } : null,
    is: isInOrder ? { from: before.is + 1, to: after.is } : null,
  };
}

// The nearest pieces on either side of a thing that are still there, wherever they went, and the stretch between them
// then and now. There is none now when the two changed sides.
export const surroundingsOf = (memory, old, now) => stretchAround(memory, old, now, (at) => stayed(old, now, at));

// The spot a thing is on: the stretch between the nearest pieces on either side that stayed where they stood. There
// always is one, as those two are in the order they were in.
function spotOf(memory, old, now) {
  const kept = stayedInOrder(old, now);
  return stretchAround(memory, old, now, (at) => kept.get(at) ?? null);
}

// A box around the thing alone groups it with nothing, so it doesn't count.
const groupHolding = (groups, at) =>
  groups.filter(([from, to]) => to - from > 1).findIndex(([from, to]) => isIn({ from, to }, at));

// The one of the two that is in the smaller group with the thing, such as the label in the same card or the name in the
// same row.
function companionOf(memory, { before, after }) {
  const [first, second] = [before, after].map(({ was }) => groupHolding(memory.groups, was));
  if (first === second) {
    return null;
  }
  return second === -1 || (first !== -1 && first < second) ? before : after;
}

function besideCompanion(memory, around, from) {
  const companion = companionOf(memory, around);
  return companion && companion.is + from - companion.was;
}

// Selected words may run on past the stretch they start in, and belong to that one.
const within = (places, span) => places.filter(({ from }) => isIn(span, from));
const isSamePlace = (place, memory, isWordless) =>
  isWordless ? place.from === memory.from : place.start === memory.start;

// The run of text that selected words start in, and how far into it.
function sentenceAt(reading, start) {
  const at = pieceAt(reading, start);
  return { key: reading.pieces[at].key, offset: start - reading.starts[at] };
}

// The places among these that are as far into the same sentence.
const placesInSentence = (reading, places, { key, offset }) =>
  places.filter(({ start }) => {
    const sentence = sentenceAt(reading, start);
    return sentence.key === key && sentence.offset === offset;
  });

// Selected words that other sentences say too are the ones in their own sentence, wherever that went. Sentences that say
// the same don't tell.
function inItsSentence(memory, old, now, { was, is }) {
  const its = sentenceAt(old, memory.start);
  const [then, there] = [placesInSentence(old, was, its), placesInSentence(now, is, its)];
  return then.length === 1 && there.length === 1 ? there[0] : null;
}

// The places that say what a thing says, before (was) and now (is).
const saidPlaces = (memory, old, now) => ({ was: placesOf(memory, old, old), is: placesOf(memory, old, now) });

// Those of them that lie in a stretch.
const inStretch = (places, around) => ({ was: within(places.was, around.was), is: within(places.is, around.is) });

// The thing among the places that say what it says, by what is told apart from its words: the sentence selected words are
// in, its rank among those near it, the one it stood beside. places are those before (was) and now (is).
function amongSame(memory, { old, now }, around, places) {
  if (places.is.length === 0) {
    return null;
  }
  const inSentence = memory.quote === null ? null : inItsSentence(memory, old, now, places);
  if (inSentence) {
    return inSentence;
  }
  const near = around.is ? inStretch(places, around) : places;
  const isWordless = ownWordsOf(old, memory) === '';
  const rank = near.was.findIndex((place) => isSamePlace(place, memory, isWordless));
  if (around.is && near.was.length === near.is.length) {
    return near.is[rank];
  }
  const beside = besideCompanion(memory, around, near.was[rank].from);
  const told = places.is.find(({ from }) => from === beside);
  if (told) {
    return told;
  }
  const isCountable = around.is ? near.is.length > 0 : places.was.length === places.is.length;
  return isCountable ? { ...near.is[Math.min(rank, near.is.length - 1)], isUnsure: true } : null;
}

// Words that are there once before and once now are the thing, wherever it went.
export function sameWords(memory, old, now, around) {
  const places = saidPlaces(memory, old, now);
  const isOnce = places.was.length === 1 && places.is.length === 1;
  return isOnce ? places.is[0] : amongSame(memory, { old, now }, around, places);
}

// What a script drew is remembered within the nearest box that the file wrote. What the file wrote has none.
const hasBox = ({ box }) => box !== null;

// A thing is looked for in one of two ways, which differ only in where: each gives the stretch it lay in and, if they are
// there, its words. What a script moves or draws stands where the script puts it at every load, so it is looked for
// wherever it went.
function lookWherever(memory, old, now) {
  const around = surroundingsOf(memory, old, now);
  return { around, same: sameWords(memory, old, now, around) };
}

// What the file itself wrote has a spot that only an edit changes, so after an edit it is looked for there alone: the
// same words elsewhere on the page are not it.
function lookOnItsSpot(memory, old, now) {
  const around = spotOf(memory, old, now);
  const places = inStretch(saidPlaces(memory, old, now), around);
  return { around, same: amongSame(memory, { old, now }, around, places) };
}

// What people commented on is what an agent is asked to change, so it says nothing about the things around it.
// Where a thing stood has none of its words in its reading.
const saidBy = ({ place: { memory }, old }) => [
  ...memory.was,
  ...(memory.stood ? [] : old.pieces.slice(memory.from, memory.to).map((piece) => letters(piece))),
];
export const commentedBy = (things) => new Set(things.flatMap((thing) => saidBy(thing)));

// Of what a script drew, numbers don't tell, they change by themselves.
export const isTelling = (piece) => piece.isDrawn && letters(piece) !== '';
// After an edit, what people commented on doesn't either.
export const tellingAfterEdit = (commented) => (piece) => isTelling(piece) && !commented.has(letters(piece));

// What tells within reach of a place, on either side of it.
const sidesOf = (reading, { from, to }, isTold) => [
  reading.pieces
    .slice(0, from)
    .filter((piece) => isTold(piece))
    .slice(-REACH),
  reading.pieces
    .slice(to)
    .filter((piece) => isTold(piece))
    .slice(0, REACH),
];
const newIn = (old, pieces) => pieces.filter((piece) => !old.letters.has(letters(piece))).length;
const goneFrom = (now, pieces) => pieces.filter((piece) => !now.letters.has(letters(piece))).length;

// Where a line repeats on several screens, what is right around it tells them apart: on another screen something of it
// is gone with something else in its place. Sorting, filtering or adding only takes away or only adds.
export function isAsRemembered({ was, is }, old, now, isTold) {
  const there = sidesOf(now, is, isTold);
  return sidesOf(old, was, isTold).every((side, which) => goneFrom(now, side) === 0 || newIn(old, there[which]) === 0);
}

const toldBy = (reading, isTold) =>
  new Set(reading.pieces.filter((piece) => isTold(piece)).map((piece) => letters(piece)));

// An edit leaves most of a screen as it was, or only adds to it or takes from it. So all that the script drew tells
// whether it is the same screen: no more of the smaller of the two was replaced than stayed.
export function isSameScreen(old, now, isTold) {
  const [before, after] = [toldBy(old, isTold), toldBy(now, isTold)];
  const kept = before.intersection(after).size;
  return before.size === 0 || (kept > 0 && isAtLeastHalf(kept, Math.min(before.size, after.size)));
}

// Numbers change by themselves, so a text says its letters. A thing without words says its name.
const saidIn = (piece) => (piece.isBlank ? piece.key : letters(piece));

export function saysTheSame(memory, old, now, span) {
  const then = old.pieces.slice(memory.from, memory.to);
  const there = now.pieces.slice(span.from, span.to);
  return then.length === there.length && then.every((piece, at) => saidIn(piece) === saidIn(there[at]));
}

const wordsIn = (text) =>
  [...WORDS.segment(text.toLowerCase())].filter((part) => part.isWordLike).map(({ segment }) => segment);

function hasMostWordsOf(a, b) {
  const [left, right] = [new Set(wordsIn(a)), new Set(wordsIn(b))];
  return left.size > 0 && isAtLeastHalf(left.intersection(right).size, Math.max(left.size, right.size));
}

const wordsOf = ({ nodes }) =>
  nodes
    .map(({ data }) => data)
    .join('')
    .replaceAll(/\s+/g, ' ')
    .trim();

const isHoldingOthers = (element, now, span) =>
  [now.pieces[span.from - 1], now.pieces[span.to]].some((piece) => piece && element.contains(piece.element));

const elementOver = (now, span) => commonElement(now.pieces.slice(span.from, span.to).map(({ element }) => element));

function climb(element, steps, now, span) {
  let climbed = element;
  for (
    let step = 0;
    step < steps && climbed.parentElement && !isHoldingOthers(climbed.parentElement, now, span);
    step++
  ) {
    climbed = climbed.parentElement;
  }
  return climbed;
}

const only = (at) => ({ from: at, to: at + 1 });

// Whether a piece can be what the thing says now: the page had it nowhere, or the thing itself said it before.
const isNews = (memory, old, piece) =>
  !old.times.has(piece.key) || (letters(piece) !== '' && memory.was.includes(letters(piece)));

// What stands now between the thing's neighbours, when both are still there: anything new, or what was part of the thing.
function inItsPlace(memory, old, now, around) {
  const isAlone = around.before.was === memory.from - 1 && around.after.was === memory.to;
  const own = new Set(old.pieces.slice(memory.from, memory.to).map(({ key }) => key));
  const between = now.pieces.slice(around.is.from, around.is.to);
  const isTaken =
    isAlone &&
    between.length > 0 &&
    between.every((piece) => piece.isBlank || own.has(piece.key) || isNews(memory, old, piece));
  return isTaken && !isHoldingOthers(elementOver(now, around.is), now, around.is) ? around.is : null;
}

const placesIn = (reading, span, key) => (reading.times.get(key) ?? []).filter((at) => isIn(span, at));

// A thing of several parts, such as a card, of which one still says the same: it is the same one among its equals.
function aroundWhatStayed(memory, old, now, around) {
  for (let at = memory.from; at < memory.to; at++) {
    const { key } = old.pieces[at];
    const [then, there] = [placesIn(old, around.was, key), placesIn(now, around.is, key)];
    if (then.length === there.length) {
      return climb(now.pieces[there[then.indexOf(at)]].element, memory.ups[at - memory.from], now, around.is);
    }
  }
  return null;
}

// A text stands to the companion as the thing did when it is as closely grouped with it: in the same row, not in the row
// that was added under it. groups are those of the text.
export function isInSameGroup(memory, around, groups) {
  const companion = companionOf(memory, around);
  return groupHolding(groups, companion.is) === groupHolding(memory.groups, companion.was);
}

export function onlyAlike(memory, now, news) {
  const alike = news.filter((at) => hasMostWordsOf(memory.words, wordsOf(now.pieces[at])));
  return alike.length === 1 ? alike[0] : null;
}

function amongNews(memory, old, now, around) {
  const news = [];
  for (let at = around.is.from; at < around.is.to; at++) {
    if (!now.pieces[at].isBlank && isNews(memory, old, now.pieces[at])) {
      news.push(at);
    }
  }
  const gone = [];
  for (let at = around.was.from; at < around.was.to; at++) {
    const { key, isBlank } = old.pieces[at];
    if (!isBlank && (at === memory.from || !now.times.has(key))) {
      gone.push(at);
    }
  }
  if (news.length === gone.length) {
    return news[gone.indexOf(memory.from)] ?? null;
  }
  const beside = besideCompanion(memory, around, memory.from);
  const isThere = news.includes(beside) && isInSameGroup(memory, around, groupsOf(now, now.pieces[beside].element));
  return isThere ? beside : onlyAlike(memory, now, news);
}

function reworded(memory, old, now, around) {
  const place = inItsPlace(memory, old, now, around);
  if (place) {
    return climb(elementOver(now, place), memory.layer, now, place);
  }
  const element = aroundWhatStayed(memory, old, now, around);
  if (element || memory.to - memory.from > 1) {
    return element;
  }
  const at = amongNews(memory, old, now, around);
  return at === null ? null : climb(now.pieces[at].element, memory.layer, now, only(at));
}

// How far down a thing stood between the pieces that stayed above and below it, measured in the text of the old reading.
// Things without words have no length there, so where nothing between the two had words it is the middle.
function shareDown(memory, { starts, text }, { before, after }) {
  const startOf = (at) => starts[at] ?? text.length;
  const [top, bottom] = [startOf(before.was + 1), startOf(after.was)];
  return bottom > top ? ((startOf(memory.from) + startOf(memory.to)) / 2 - top) / (bottom - top) : 0.5;
}

// Where a thing that is gone stood in a reading: the positions of the pieces it lay between, null at an edge, and how far
// down between them.
const standingOf = (memory, old, around) => ({
  before: around.before.isEdge ? null : around.before.is,
  after: around.after.isEdge ? null : around.after.is,
  y: shareDown(memory, old, around),
});

// The gap at a place where a thing stood, on the page as it is shown.
function gapAt(stood, { x, isBesideBefore }, now) {
  const shownFrom = (first, step) => {
    for (let at = first; at >= 0 && at < now.pieces.length; at += step) {
      if (isShown(now.pieces[at].element)) {
        return now.pieces[at].element;
      }
    }
    return null;
  };
  const above = stood.before === null ? null : shownFrom(stood.before, -1);
  const below = stood.after === null ? null : shownFrom(stood.after, 1);
  const gap = { above, below, x, y: stood.y, isBesideBefore };
  return above || below ? { element: above ?? below, gap, stood } : null;
}

// Where a thing stood was worked out on one state, by the tab that still had what the thing was. Its neighbours there are
// looked for as any other piece that stayed.
function gapWhereStood(memory, old, now) {
  const { before, after, y } = memory.stood;
  const [above, below] = [before, after].map((at) => (at === null ? null : stayed(old, now, at)));
  const isLost = (before !== null && above === null) || (after !== null && below === null);
  return isLost ? null : gapAt({ before: above, after: below, y }, memory, now);
}

const hitOf = (memory, now, place) =>
  memory.quote === null
    ? { element: climb(elementOver(now, place), memory.layer, now, place) }
    : { range: rangeIn(now, place.start, place.end) };

const foundAt = (memory, now, place) => ({
  ...hitOf(memory, now, place),
  isUnsure: place.isUnsure === true,
  isSure: !place.isUnsure,
});

const hitOn = (element) => ({ element, isUnsure: false, isSure: true });

function quoteIn(memory, old, now, span) {
  const start = now.starts[span.from] + memory.start - old.starts[memory.from];
  const places = within(placesOf(memory, old, now), span);
  return places.find((place) => place.start === start) ?? (places.length === 1 ? places[0] : null);
}

// The element the thing was last surely seen in, while it still says what the thing said.
function inItsElement(memory, old, now, element) {
  const span = element && spanOf(now, element);
  if (!span || !saysTheSame(memory, old, now, span)) {
    return null;
  }
  const quoted = memory.quote === null ? null : quoteIn(memory, old, now, span);
  return quoted ? foundAt(memory, now, quoted) : hitOn(element);
}

// Only clicks and the page's own scripts changed the page, and they can bring back what they took away. So a thing that
// isn't there, or stands among other things, has no pin until it is back.
function findInSameSource(memory, old, now, lastSeen) {
  const kept = inItsElement(memory, old, now, lastSeen);
  if (kept) {
    return kept;
  }
  const { around, same } = lookWherever(memory, old, now);
  const isHere = (span) => isAsRemembered({ was: memory, is: span }, old, now, isTelling);
  if (same) {
    return isHere(same) ? foundAt(memory, now, same) : null;
  }
  const element = around.is && reworded(memory, old, now, around);
  const span = element && spanOf(now, element);
  return span && saysTheSame(memory, old, now, span) && isHere(span) ? hitOn(element) : null;
}

// Where pieces of the old reading that are gone would stand now, each stretch between neighbours that stayed once.
function gapsOf(gone, old, now) {
  const gaps = [];
  let judged = 0;
  for (const at of gone) {
    if (at < judged) {
      continue;
    }
    const around = surroundingsOf(only(at), old, now);
    gaps.push(around.is ?? { from: 0, to: now.pieces.length });
    judged = around.after.was;
  }
  return gaps;
}

// Once a thing's words are gone, only the rest of what the script drew tells whether this is still its screen. On another
// screen something of it is gone with something else in its place. What was only removed or only added tells nothing.
// is is where the thing itself stands now, if it was reworded.
export function isStillItsScreen({ was, is }, old, now, isTold) {
  const told = old.pieces
    .keys()
    .filter((at) => !isIn(was, at) && isTold(old.pieces[at]))
    .toArray();
  const gone = told.filter((at) => !now.letters.has(letters(old.pieces[at])));
  if (gone.length > 0 && gone.length === told.length) {
    return false;
  }
  const others = now.pieces.filter((_piece, at) => !(is && isIn(is, at)));
  const news = new Set(others.filter((piece) => isTold(piece) && !old.letters.has(letters(piece))));
  const isUntouched = ({ from, to }) => now.pieces.slice(from, to).every((piece) => !news.has(piece));
  return news.size === 0 || gapsOf(gone, old, now).every((gap) => isUntouched(gap));
}

// Somebody edited the page. A comment on what the file wrote stays on the spot it was left on, whatever became of its
// thing: the thing is there while the spot says its words, it was rewritten when the spot says something else, and it was
// removed or moved when nothing stands there. What a script drew is looked for wherever the script put it this time. With
// its words a thing is surely found only where nothing around it was replaced: a memory taken again on a screen that only
// looks like its own would stay there. Without them it is found only on what is still its screen.
function findInEditedSource(memory, old, now, isTold) {
  const look = hasBox(memory) ? lookWherever : lookOnItsSpot;
  const { around, same } = look(memory, old, now);
  if (same) {
    const hit = isSameScreen(old, now, isTold) ? foundAt(memory, now, same) : null;
    return hit && { ...hit, isSure: hit.isSure && isAsRemembered({ was: memory, is: same }, old, now, isTold) };
  }
  const element = around.is && reworded(memory, old, now, around);
  if (!isStillItsScreen({ was: memory, is: element && spanOf(now, element) }, old, now, isTold)) {
    return null;
  }
  return element ? hitOn(element) : gapAt(standingOf(memory, old, around), memory, now);
}

const rootOf = (memory, index) => (hasBox(memory) ? queryOrNull(index.doc, memory.box) : index.doc.body);
const readingIn = (root, memory, index, isWritten) => readingOf(index, root, { isDrawn: hasBox(memory), isWritten });

// A thing is known by how it is remembered and, while the page stays loaded, by the element it was last surely seen in.
// The page is known by the state of its source, the elements its file has, and what people commented on.
export function findAgain({ place, old, element }, index, { file, isWritten, commented }) {
  const { memory } = place;
  const root = rootOf(memory, index);
  if (!root) {
    return null;
  }
  const now = readingIn(root, memory, index, isWritten);
  if (memory.stood) {
    return place.source === file ? gapWhereStood(memory, old, now) : null;
  }
  const hit =
    place.source === file
      ? findInSameSource(memory, old, now, root.contains(element) ? element : null)
      : findInEditedSource(memory, old, now, tellingAfterEdit(commented));
  return hit && memory.isUnsure === true ? { ...hit, isUnsure: true, isSure: false } : hit;
}

function boxOf(element, isWritten) {
  let box = element.parentElement;
  while (box.parentElement && !isWritten(box)) {
    box = box.parentElement;
  }
  return box;
}

const isBeside = (a, b) => Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > Math.min(a.height, b.height) / 2;

function groupsOf(reading, element) {
  const groups = [];
  for (let group = element.parentElement; group; group = group.parentElement) {
    const { from, to } = spanOf(reading, group);
    const last = groups.at(-1);
    if (!last || last[0] !== from || last[1] !== to) {
      groups.push([from, to]);
    }
  }
  return groups;
}

function stepsUp(from, to) {
  let steps = 0;
  for (let inner = from; inner !== to && to.contains(inner); inner = inner.parentElement) {
    steps += 1;
  }
  return steps;
}

// The browser may begin a selection in the space before its first letter, or at the end of the line above.
function firstLetterIn(range) {
  const root = elementOf(range.commonAncestorContainer);
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const from = node === range.startContainer ? range.startOffset : 0;
    const offset = range.intersectsNode(node) ? node.data.slice(from).search(/\S/) : -1;
    if (offset !== -1) {
      return { node, offset: from + offset };
    }
  }
  return null;
}

function quotePlaceIn(reading, letter, quote) {
  const start = placeIn(reading, letter);
  return start !== null && reading.text.startsWith(quote, start) ? start : null;
}

// A selection is remembered by where its first letter is.
function subjectOf({ element, range }) {
  if (!range) {
    return { thing: element, letter: null, quote: null };
  }
  const letter = firstLetterIn(range);
  return { thing: elementOf(letter.node), letter, quote: squash(range.toString()) };
}

const saved = new WeakMap();

// The pieces of a reading as they are saved. Everything remembered on one reading gets the same list.
function piecesOf(reading) {
  if (!saved.has(reading)) {
    saved.set(
      reading,
      reading.pieces.map(({ key, isBlank, isDrawn }) => [key, isBlank, isDrawn]),
    );
  }
  return saved.get(reading);
}

// The pieces of what the page's file wrote, as they are saved: the reading remember takes for a thing the file has.
export const writtenPieces = (index, isWritten) =>
  piecesOf(readingOf(index, index.doc.body, { isDrawn: false, isWritten }));

// Where a pin at point is at its thing: how far across the area the thing shares with its neighbours, and whether it
// stands beside the piece before it.
function pinAt(point, thing, [before, after]) {
  const beside = [before, after].filter(Boolean).map(({ element }) => element);
  const area = commonElement([thing, ...beside]).getBoundingClientRect();
  return {
    x: (point.x - area.left) / (area.width || 1),
    isBesideBefore:
      Boolean(before) &&
      isShown(before.element) &&
      isBeside(before.element.getBoundingClientRect(), thing.getBoundingClientRect()),
  };
}

// A thing as it is on the page now: where it lies in a reading, the pieces of that reading, and the state of the page's
// source they are of. pinOf says where its pin is at it.
function take(hit, index, { file, isWritten }, pinOf) {
  const { thing, letter, quote } = subjectOf(hit);
  const box = isWritten(thing) ? null : boxOf(thing, isWritten);
  const root = box ?? index.doc.body;
  const reading = readingOf(index, root, { isDrawn: box !== null, isWritten });
  const span = spanOf(reading, thing);
  if (!span) {
    return null;
  }
  const start = letter ? quotePlaceIn(reading, letter, quote) : reading.starts[span.from];
  if (start === null) {
    return null;
  }
  const memory = {
    box: box && placeOf(box),
    ...span,
    words: wordsOf(reading.pieces[span.from]),
    quote,
    start,
    layer: stepsUp(elementOver(reading, span), thing),
    ups: reading.pieces.slice(span.from, span.to).map(({ element }) => stepsUp(element, thing)),
    groups: groupsOf(reading, thing),
    was: [],
    ...pinOf(thing, [reading.pieces[span.from - 1], reading.pieces[span.to]]),
  };
  return isWithin(memory, limits.placeKilobytes) ? { source: file, memory, pieces: piecesOf(reading) } : null;
}

// A thing that is drawn, remembered with its pin at point.
export const remember = (hit, point, index, page) =>
  take(hit, index, page, (thing, beside) => pinAt(point, thing, beside));

// A thing that is not drawn has nothing to measure: its pin stays where memory has it.
export const rememberUndrawn = (hit, { x, isBesideBefore }, index, page) =>
  take(hit, index, page, () => ({ x, isBesideBefore }));

// Where a thing is gone on the page as it is now, for those who get this state of it and no other. hit is the gap found
// there, by the thing remembered as memory.
export function rememberStood(hit, memory, index, { file, isWritten }) {
  const { box, x, isBesideBefore, was } = memory;
  const pieces = piecesOf(readingIn(rootOf(memory, index), memory, index, isWritten));
  const stood = { box, stood: hit.stood, x, isBesideBefore, was };
  return isWithin(stood, limits.placeKilobytes) ? { source: file, memory: stood, pieces } : null;
}

const isCount = (value) => Number.isSafeInteger(value) && value >= 0;
const isString = (value) => typeof value === 'string';
const isListOf = (value, isOne) => Array.isArray(value) && value.every((item) => isOne(item));
const isSpan = (from, to, length) => isCount(from) && isCount(to) && from < to && to <= length;

// A thing starts where its first piece does, and selected words where they stand in it.
function isStartOfThing({ from, to, quote, start }, { starts, text }) {
  if (quote === null) {
    return start === starts[from];
  }
  const isInThing = isCount(start) && start >= starts[from] && start < (starts[to] ?? text.length);
  return isString(quote) && quote !== '' && isInThing && text.startsWith(quote, start);
}

// What a memory says of the pieces of its reading: its thing, how far above each of them the thing's element is, and the
// stretches the boxes around the thing hold.
function isFitting(memory, pieces) {
  const { from, to, ups, groups } = memory;
  const isGroup = (group) => isListOf(group, isCount) && group.length === 2 && isSpan(...group, pieces.length);
  return (
    isSpan(from, to, pieces.length) &&
    isStartOfThing(memory, readingFrom(pieces)) &&
    isListOf(ups, isCount) &&
    ups.length === to - from &&
    isListOf(groups, isGroup)
  );
}

// What a thing's memory and one of where it stood both say.
const isOfAThing = ({ box, was, x, isBesideBefore }) =>
  (box === null || isString(box)) &&
  isListOf(was, isString) &&
  Number.isFinite(x) &&
  typeof isBesideBefore === 'boolean';

// It stood between two pieces of the reading, or between one and an edge.
function isStanding(stood, pieces) {
  if (!stood) {
    return false;
  }
  const { before, after, y } = stood;
  const isEnd = (at) => at === null || (isCount(at) && at < pieces.length);
  return isEnd(before) && isEnd(after) && (before !== null || after !== null) && Number.isFinite(y);
}

// Whether this is a memory as remember or rememberStood makes one, of a reading of these pieces. A memory a guest sent
// may be anything.
export function isMemory(memory, pieces) {
  if (!memory) {
    return false;
  }
  if ('stood' in memory) {
    return isOfAThing(memory) && isStanding(memory.stood, pieces);
  }
  if (!isFitting(memory, pieces)) {
    return false;
  }
  const { words, layer } = memory;
  return isOfAThing(memory) && isString(words) && isCount(layer);
}

// A thing that is one of several alike, for those who get this state of the page and no other: next is where it was found.
export const asUnsure = (next) => ({ ...next, memory: { ...next.memory, isUnsure: true } });

// A thing as it is known from a saved place. A place without its reading, or with what is no reading or no memory,
// counts as none: the thing then has no pin.
export function thingFrom(place, pieces) {
  return place && isReading(pieces) && isMemory(place.memory, pieces)
    ? { place, old: readingFrom(pieces), element: null }
    : { place: null, old: null, element: null };
}

// A thing that is found again keeps what it said before: next is what it is remembered by from now on. A thing that said
// too much to save that stays as it was remembered.
export function rememberedAfter(thing, next) {
  const memory = { ...next.memory, was: [...new Set(saidBy(thing))] };
  return isWithin(memory, limits.placeKilobytes) ? { ...next, memory } : null;
}

const clampTo = (value, low, high) => Math.min(Math.max(value, low), high);

export function pointInGap({ gap: { above, below, x, y, isBesideBefore } }) {
  const [before, after] = [above, below].map((element) =>
    element && isShown(element) ? element.getBoundingClientRect() : null,
  );
  const beside = [above, below].filter(Boolean);
  const frame = commonElement([beside[0].parentElement, ...beside]);
  if (before && isBesideBefore) {
    return { x: before.right + 6, y: before.top + before.height / 2, frame };
  }
  const area = frame.getBoundingClientRect();
  const across = clampTo(area.left + x * area.width, area.left, area.right);
  if (before && after && after.top >= before.bottom) {
    return { x: across, y: before.bottom + y * (after.top - before.bottom), frame };
  }
  return { x: across, y: before ? before.bottom : after.top, frame };
}
