import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  asUnsure,
  commentedBy,
  findAgain,
  isAsRemembered,
  isInSameGroup,
  isMemory,
  isSameScreen,
  isStillItsScreen,
  isTelling,
  onlyAlike,
  pointInGap,
  remember,
  rememberedAfter,
  rememberStood,
  rememberUndrawn,
  sameWords,
  saysTheSame,
  surroundingsOf,
  tellingAfterEdit,
  thingFrom,
} from '../web/overlay/again.js';
import { asReading, isReading, placeIn, readingFrom } from '../web/overlay/reading.js';

const pieceOf = (words, isDrawn) => ({ key: words.replaceAll(/\s+/g, ''), isBlank: false, isDrawn, words });
const drawn = (...texts) => texts.map((words) => pieceOf(words, true));
const written = (...texts) => texts.map((words) => pieceOf(words, false));
const picture = (name) => ({ key: `<img:${name}>`, isBlank: true, isDrawn: true, words: '' });

const THING = 'Total cost';
const at = (reading) => {
  const from = reading.pieces.findIndex(({ words }) => words === THING);
  return { from, to: from + 1 };
};

function isAround(before, after, isTold = isTelling) {
  const [old, now] = [asReading(before), asReading(after)];
  return isAsRemembered({ was: at(old), is: at(now) }, old, now, isTold);
}

test('a thing is as remembered while the texts around it stay', () => {
  const page = drawn('Rent', 'Food', THING, 'Travel', 'Books');
  assert.equal(isAround(page, page), true);
});

test('a thing is as remembered when rows around it only went away', () => {
  assert.equal(isAround(drawn('Rent', 'Food', THING, 'Travel', 'Books'), drawn('Food', THING, 'Books')), true);
});

test('a thing is as remembered when rows around it were only added', () => {
  assert.equal(isAround(drawn('Rent', THING, 'Books'), drawn('Rent', 'Food', THING, 'Travel', 'Books')), true);
});

test('a thing is as remembered when a number beside it changes', () => {
  assert.equal(isAround(drawn('Rent 100', THING, 'Books 5'), drawn('Rent 250', THING, 'Books 6')), true);
});

test('a thing is as remembered when the rows around it are sorted in another way', () => {
  assert.equal(isAround(drawn('Rent', 'Food', THING, 'Travel'), drawn('Travel', THING, 'Food', 'Rent')), true);
});

test('a thing is not as remembered when one text beside it was replaced by another', () => {
  const before = drawn('Rent', 'Food', THING, 'Travel', 'Books');
  assert.equal(isAround(before, drawn('Rent', 'Food', THING, 'Travel', 'Games')), false);
  assert.equal(isAround(before, drawn('Rent', 'Drinks', THING, 'Travel', 'Books')), false);
});

test('a text of the file itself says nothing about what a script drew', () => {
  const before = [...written('Costs'), ...drawn('Rent', THING), ...written('Made in May')];
  const after = [...written('Prices'), ...drawn('Rent', THING), ...written('Made in June')];
  assert.equal(isAround(before, after), true);
});

const asSaved = (pieces) => pieces.map(({ key, isBlank, isDrawn }) => [key, isBlank, isDrawn]);

const commentOn = (text, pieces) => {
  const from = pieces.findIndex(({ words }) => words === text);
  return { place: { memory: { from, to: from + 1, was: [] } }, old: readingFrom(asSaved(pieces)) };
};

// What tells after an edit when people commented on these texts of the page.
const toldBeside = (pieces, ...texts) => tellingAfterEdit(commentedBy(texts.map((text) => commentOn(text, pieces))));
const NO_COMMENTS = tellingAfterEdit(commentedBy([]));

test('after an edit, only a replaced text that nobody commented on tells that a thing is not as remembered', () => {
  const before = drawn('Rent', 'Food', THING, 'Travel');
  const commentedOn = drawn('Rent', 'Meals', THING, 'Travel');
  assert.equal(isAround(before, commentedOn, toldBeside(before, 'Food')), true);
  assert.equal(isAround(before, commentedOn, isTelling), false);
  assert.equal(isAround(before, drawn('House', 'Food', THING, 'Travel'), toldBeside(before, 'Food')), false);
});

function isStill(before, after, { reworded = null, isTold = NO_COMMENTS } = {}) {
  const [old, now] = [asReading(before), asReading(after)];
  const place = now.pieces.findIndex(({ words }) => words === reworded);
  const span = place === -1 ? null : { from: place, to: place + 1 };
  return isStillItsScreen({ was: at(old), is: span }, old, now, isTold);
}

const COSTS = drawn('Costs', 'Rent', 'Food', THING, 'Travel', 'Books');

test('a screen that shares a card with the one of a thing, but has another title and button, is another screen', () => {
  const card = drawn('Name', 'Role', 'Company', 'City', 'Phone', 'Website');
  const waiting = [...drawn('Waiting for you'), ...card, ...drawn(THING)];
  const first = [...drawn('Already here'), ...card, ...drawn('Request access')];
  assert.equal(isStill(waiting, first, { reworded: 'Request access' }), false);
  assert.equal(isStill(waiting, first), false);
});

test('a screen is still that of a thing that was only removed, alone or with the line beside it', () => {
  assert.equal(isStill(COSTS, drawn('Costs', 'Rent', 'Food', 'Travel', 'Books')), true);
  assert.equal(isStill(COSTS, drawn('Costs', 'Rent', 'Travel', 'Books')), true);
});

test('a screen is still that of a reworded thing when other lines were only added or only removed', () => {
  assert.equal(
    isStill(COSTS, drawn('Costs', 'Rent', 'Food', 'Sum', 'Travel', 'Music', 'Books'), { reworded: 'Sum' }),
    true,
  );
  assert.equal(isStill(COSTS, drawn('Costs', 'Rent', 'Sum', 'Travel'), { reworded: 'Sum' }), true);
});

test('a screen where a thing and another text were replaced is not known to be that of the thing', () => {
  assert.equal(isStill(COSTS, drawn('Costs', 'Rent', 'Food', 'Sum', 'Travel', 'Novels'), { reworded: 'Sum' }), false);
  assert.equal(isStill(COSTS, drawn('Costs', 'Rent', 'Meals', 'Sum', 'Travel', 'Books'), { reworded: 'Sum' }), false);
});

test('a text that people commented on and that was replaced does not tell that a screen is another one', () => {
  const after = drawn('Costs', 'Rent', 'Food', 'Sum', 'Travel', 'Novels');
  assert.equal(isStill(COSTS, after, { reworded: 'Sum', isTold: toldBeside(COSTS, 'Books') }), true);
});

test('a screen of which nothing is left is another screen', () => {
  assert.equal(isStill(COSTS, drawn('Name', 'Address')), false);
  assert.equal(isStill(COSTS, []), false);
});

test('a thing of the file itself is on its screen whatever else changed', () => {
  const page = written('Costs', 'Rent', THING, 'Travel');
  assert.equal(isStill(page, written('Prices', 'Rent', 'Sum', 'Trips'), { reworded: 'Sum' }), true);
  assert.equal(isStill(page, written('Prices', 'Home')), true);
});

test('every place where a text went is looked at, also after one that holds nothing new', () => {
  const before = drawn('Costs', 'Rent', THING, 'Travel', 'Books', 'Music', 'Gifts');
  assert.equal(isStill(before, drawn('Costs', 'Travel', 'Books', 'Games', 'Gifts')), false);
  assert.equal(isStill(before, drawn('Costs', 'Travel', 'Books', 'Gifts')), true);
});

const isScreen = (before, after, isTold = NO_COMMENTS) => isSameScreen(asReading(before), asReading(after), isTold);
const HOME = drawn('Rent', 'Food', 'Travel', 'Books', 'Music', 'Garden', 'Phone', 'Water');

test('a screen is the same one after a few of its texts were reworded', () => {
  const after = drawn('House', 'Meals', 'Travel', 'Books', 'Music', 'Garden', 'Phone', 'Water');
  assert.equal(isScreen(HOME, after), true);
});

test('a screen is the same one after most of it was removed or added', () => {
  assert.equal(isScreen(HOME, HOME.slice(0, 2)), true);
  assert.equal(isScreen(HOME.slice(0, 2), HOME), true);
});

test('a small screen that shares one text with a big one is another screen', () => {
  assert.equal(isScreen(HOME, drawn('Rent', 'Name', 'Address')), false);
});

test('a screen that shares no text is another screen', () => {
  assert.equal(isScreen(HOME, drawn('Name', 'Address')), false);
  assert.equal(isScreen(HOME, []), false);
});

test('a screen that had no text of its own is taken for the same one', () => {
  assert.equal(isScreen([...written('Costs'), ...drawn('100'), picture('Chart')], drawn('Rent')), true);
});

test('what people commented on does not tell one screen from another', () => {
  const before = drawn('Rent', 'Food', 'Travel', 'Books');
  const after = drawn('Rent', 'Meals', 'Trips', 'Novels');
  assert.equal(isScreen(before, after), false);
  assert.equal(isScreen(before, after, toldBeside(before, 'Food', 'Travel')), true);
});

function isSaying(before, after) {
  const [old, now] = [asReading(before), asReading(after)];
  return saysTheSame({ from: 0, to: before.length }, old, now, { from: 0, to: after.length });
}

test('a thing says the same when only its numbers are others', () => {
  assert.equal(isSaying(drawn('Rent', '100 euros'), drawn('Rent', '1,250 euros')), true);
  assert.equal(isSaying(drawn('100'), drawn('250')), true);
});

test('a thing with other words says something else', () => {
  assert.equal(isSaying(drawn('Rent', '100 euros'), drawn('Rent', '100 dollars')), false);
});

test('a thing with more or fewer parts says something else', () => {
  assert.equal(isSaying(drawn('Rent', 'Food'), drawn('Rent')), false);
  assert.equal(isSaying(drawn('Rent'), drawn('Rent', 'Food')), false);
});

test('a wordless thing says its name', () => {
  assert.equal(isSaying([picture('Team photo')], [picture('Team photo')]), true);
  assert.equal(isSaying([picture('Team photo')], [picture('Office')]), false);
  assert.equal(isSaying([picture('Team photo')], drawn('100')), false);
});

test('selected words that run past the thing they start in are found among their equals', () => {
  const before = drawn('Rent', THING, 'Travel', THING, 'Trains');
  const old = asReading(before);
  const selected = { ...at(old), quote: 'costTra', start: old.text.indexOf('costTra'), groups: [] };
  const lookIn = (pieces) => {
    const now = asReading(pieces);
    return sameWords(selected, old, now, surroundingsOf(selected, old, now));
  };
  assert.equal(lookIn(before).from, 1);
  const added = lookIn(drawn('Rent', THING, 'Traps', THING, 'Travel', THING, 'Trains'));
  assert.deepEqual({ from: added.from, isUnsure: added.isUnsure }, { from: 1, isUnsure: true });
});

test('selected words that another sentence says too are found in their own sentence, wherever it went', () => {
  const [cost, slow, cache] = [
    ['Cost', 'About two hundred dollars.'],
    ['Risks', 'Second, the rollback is slow.'],
    ['Results', 'Second place went to the cache.'],
  ];
  const old = asReading(written(...cost, ...slow, ...cache));
  const selected = { from: 3, to: 4, quote: 'Second', start: old.starts[3], groups: [] };
  const lookIn = (...texts) => {
    const now = asReading(written(...texts));
    return sameWords(selected, old, now, surroundingsOf(selected, old, now));
  };
  const moved = lookIn(...cost, ...cache, ...slow);
  assert.deepEqual({ from: moved?.from, isUnsure: moved?.isUnsure }, { from: 5, isUnsure: undefined });
  assert.equal(lookIn(...cost, ...cache), null, 'its sentence is gone, and the other one is not it');
  const twice = lookIn(...cost, ...cache, ...slow, ...slow);
  assert.ok(!twice || twice.isUnsure, 'two sentences that say the same are not told apart by what they say');
});

test('a letter on the page has its position in the text of the reading', () => {
  const [rent, total, cost, other] = ['\n  Rent 100 ', ' Total', ' cost\n', 'Not read'].map((data) => ({ data }));
  const reading = asReading([
    { key: 'Rent100', isBlank: false, nodes: [rent] },
    { key: '<img:Chart>', isBlank: true, nodes: [] },
    { key: 'Totalcost', isBlank: false, nodes: [total, cost] },
  ]);
  const letterAt = (node, letter) => placeIn(reading, { node, offset: node.data.indexOf(letter) });
  assert.equal(letterAt(rent, 'R'), 0);
  assert.equal(letterAt(rent, '1'), reading.text.indexOf('100'));
  assert.equal(letterAt(total, 'T'), reading.text.indexOf('Total'));
  assert.equal(letterAt(cost, 's'), reading.text.indexOf('st'));
  assert.equal(letterAt(other, 'N'), null);
});

const shown = (...texts) => drawn(...texts).map((piece) => ({ ...piece, nodes: [{ data: piece.words }] }));

function compare({ before, thing, groups, after }) {
  const [old, now] = [asReading(shown(...before)), asReading(shown(...after))];
  const from = before.indexOf(thing);
  const memory = { from, to: from + 1, groups, words: thing };
  return { memory, old, now, around: surroundingsOf(memory, old, now) };
}

test('the new text beside the name in the same row is the reworded one, though another row says nearly the same', () => {
  const { memory, around } = compare({
    before: ['Ann', '3 open tasks', 'Ben', '5 open tasks'],
    thing: '3 open tasks',
    groups: [
      [0, 2],
      [0, 4],
    ],
    after: ['Ann', 'All done', 'Zoe', '4 open tasks', 'Ben', '5 open tasks'],
  });
  const groupsOfAllDone = [
    [0, 2],
    [0, 6],
  ];
  assert.equal(isInSameGroup(memory, around, groupsOfAllDone), true);
});

const ORDERS = {
  before: ['Ann', '100', 'Bob', '200', '5 orders, 2578 in total'],
  thing: '5 orders, 2578 in total',
  after: ['Ann', '100', 'Bob', '200', 'Cid', '505', '6 orders, 3083 in total'],
};
const GROUPS_OF_CID = [
  [4, 6],
  [0, 6],
  [0, 7],
];

test('a text in a row that was added is not the line under the table, and the one that says nearly the same is', () => {
  const { memory, now, around } = compare({ ...ORDERS, groups: [[0, 5]] });
  assert.equal(isInSameGroup(memory, around, GROUPS_OF_CID), false);
  assert.equal(onlyAlike(memory, now, [4, 5, 6]), 6);
});

test('a box around the thing alone does not count as a group', () => {
  const groups = [
    [4, 5],
    [0, 5],
  ];
  const { memory, around } = compare({ ...ORDERS, groups });
  assert.equal(isInSameGroup(memory, around, GROUPS_OF_CID), false);
});

test('of several new texts that say nearly the same, none is the thing', () => {
  const { memory, now } = compare({
    before: ['Ann', '3 open tasks'],
    thing: '3 open tasks',
    groups: [[0, 2]],
    after: ['Ann', '4 open tasks', '6 open tasks'],
  });
  assert.equal(onlyAlike(memory, now, [1, 2]), null);
});

test('a saved list of pieces reads like the pieces it was made of, and once', () => {
  const pieces = [...drawn('Rent', THING), picture('Chart'), ...written('Books')];
  const saved = asSaved(pieces);
  const [then, now] = [readingFrom(saved), asReading(pieces)];
  assert.deepEqual([then.text, then.starts, [...then.letters]], [now.text, now.starts, [...now.letters]]);
  assert.equal(readingFrom(saved), then);
});

test('what people commented on includes what it said before it was remembered again', () => {
  const comment = commentOn(THING, drawn('Rent', THING));
  comment.place.memory.was = ['Sum'];
  assert.deepEqual(commentedBy([comment]), new Set(['Sum', 'Totalcost']));
  const next = rememberedAfter(comment, { source: 'two', memory: { from: 0, to: 1, was: [] }, pieces: [] });
  assert.deepEqual([next.source, next.memory.was], ['two', ['Sum', 'Totalcost']]);
});

test('a thing that said too much before to be saved is not remembered again', () => {
  const comment = commentOn(THING, drawn('Rent', THING));
  comment.place.memory.was = ['a'.repeat(64 * 1024)];
  assert.equal(rememberedAfter(comment, { source: 'two', memory: { from: 0, to: 1, was: [] }, pieces: [] }), null);
});

// A page of paragraphs, with no more of the browser than remembering a thing on it takes.
Object.assign(globalThis, { Node: { ELEMENT_NODE: 1, TEXT_NODE: 3 }, NodeFilter: { SHOW_ELEMENT: 1, SHOW_TEXT: 4 } });

const BOX = { left: 0, top: 0, width: 100, height: 20, right: 100, bottom: 20 };

function elementOfNodes(localName, childNodes) {
  const element = {
    nodeType: 1,
    localName,
    childNodes,
    parentElement: null,
    contains: (other) => other === element || childNodes.some((node) => node.nodeType === 1 && node.contains(other)),
    closest: () => null,
    getAttribute: () => null,
    getBoundingClientRect: () => BOX,
    getClientRects: () => [BOX],
    checkVisibility: () => true,
  };
  for (const node of childNodes) {
    node.parentElement = element;
  }
  return element;
}

const within = (element) => (element.childNodes ?? []).flatMap((node) => [node, ...within(node)]);

// Text nodes come only when they are asked for.
function createTreeWalker(root, what) {
  const nodes = within(root).filter((node) => node.nodeType === 1 || what & NodeFilter.SHOW_TEXT);
  return { nextNode: () => nodes.shift() ?? null };
}

function pageSaying(...texts) {
  const paragraphs = texts.map((data) => elementOfNodes('p', [{ nodeType: 3, data, nextSibling: null }]));
  const body = elementOfNodes('body', paragraphs);
  body.ownerDocument = { body, createTreeWalker };
  for (const paragraph of paragraphs) {
    paragraph.ownerDocument = body.ownerDocument;
  }
  return { index: { doc: body.ownerDocument }, paragraphs };
}

const PAGE = { file: 'one', isWritten: () => true };
const rememberOn = ({ index }, hit) => remember(hit, { x: 10, y: 10 }, index, PAGE);

function remembered() {
  const page = pageSaying('Rent', 'Food and drinks', 'Travel');
  const { memory, pieces } = structuredClone(rememberOn(page, { element: page.paragraphs[1] }));
  return { memory, pieces };
}

test('a memory that is taken on a thing, or on selected words of it, is a memory', () => {
  const { memory, pieces } = remembered();
  assert.equal(isMemory(memory, pieces), true);
  assert.equal('own' in memory, false, 'the reading has the words already');
  const page = pageSaying('Rent', 'Food and drinks', 'Travel');
  const [node] = page.paragraphs[1].childNodes;
  const range = {
    commonAncestorContainer: page.paragraphs[1],
    startContainer: node,
    startOffset: 2,
    intersectsNode: () => true,
    toString: () => 'od and',
  };
  const selected = structuredClone(rememberOn(page, { range }));
  assert.equal(selected.memory.quote, 'odand');
  assert.equal(isMemory(selected.memory, selected.pieces), true);
});

test('a thing that is not drawn is remembered all the same, with its pin where it was', () => {
  const page = pageSaying('Rent', 'Food and drinks', 'Travel');
  const hit = { element: page.paragraphs[1] };
  const seen = structuredClone(rememberOn(page, hit));
  const pin = { x: 0.25, isBesideBefore: true };
  const unseen = structuredClone(rememberUndrawn(hit, { ...seen.memory, ...pin }, page.index, PAGE));
  assert.deepEqual(unseen, { ...seen, memory: { ...seen.memory, ...pin } });
  assert.equal(isMemory(unseen.memory, unseen.pieces), true);
});

test('a memory that is too long to be saved is not taken', () => {
  const page = pageSaying('word '.repeat(20_000));
  assert.equal(rememberOn(page, { element: page.paragraphs[0] }), null);
});

const isDamaged = (change) => {
  const { memory, pieces } = remembered();
  return !isMemory({ ...memory, ...change }, pieces);
};

test('a memory with a field of another type is none', () => {
  const changes = [
    { box: 1 },
    { from: '1' },
    { to: 1.5 },
    { words: null },
    { quote: 1 },
    { quote: '' },
    { start: '4' },
    { layer: -1 },
    { ups: 'none' },
    { ups: [null] },
    { groups: {} },
    { groups: [[0]] },
    { groups: [['0', 1]] },
    { was: null },
    { was: [1] },
    { x: null },
    { isBesideBefore: 1 },
  ];
  for (const change of changes) {
    assert.equal(isDamaged(change), true, JSON.stringify(change));
  }
});

test('a memory that points outside its reading is none', () => {
  const changes = [
    { from: -1 },
    { to: 4 },
    { from: 2 },
    { start: 0 },
    { start: 99 },
    { quote: 'Travel' },
    { quote: 'Food', start: 0 },
    { ups: [] },
    { ups: [0, 0] },
    { groups: [[0, 4]] },
    { groups: [[2, 1]] },
  ];
  for (const change of changes) {
    assert.equal(isDamaged(change), true, JSON.stringify(change));
  }
});

test('a memory that misses a field is none', () => {
  const { memory, pieces } = remembered();
  for (const field of Object.keys(memory)) {
    const rest = Object.fromEntries(Object.entries(memory).filter(([name]) => name !== field));
    assert.equal(isMemory(rest, pieces), false, field);
  }
  assert.equal(isMemory(null, pieces), false);
});

test('a reading is a list of a key and two yes or no', () => {
  assert.equal(isReading([['Rent', false, true]]), true);
  assert.equal(isReading([]), true);
  for (const value of [null, {}, 'Rent', [null], [['Rent', false]], [[1, false, true]], [['Rent', 0, true]]]) {
    assert.equal(isReading(value), false, JSON.stringify(value));
  }
});

test('a saved place without a reading or a memory counts as no place', () => {
  const { memory, pieces } = remembered();
  const place = { source: 'one', memory };
  assert.equal(thingFrom(place, pieces).place, place);
  assert.equal(thingFrom(place, pieces).old, readingFrom(pieces));
  const none = { place: null, old: null, element: null };
  assert.deepEqual(thingFrom(null, pieces), none);
  assert.deepEqual(thingFrom(place, null), none);
  assert.deepEqual(thingFrom(place, [['Rent']]), none);
  assert.deepEqual(thingFrom({ source: 'one', memory: { from: 0 } }, pieces), none);
});

// The thing as it is found once the page was edited and says these texts.
function findAfterEdit(before, index, after, saidBefore = []) {
  const page = pageSaying(...before);
  const { memory, pieces } = rememberOn(page, { element: page.paragraphs[index] });
  const thing = thingFrom({ source: 'one', memory: { ...memory, was: saidBefore } }, pieces);
  return findAgain(thing, pageSaying(...after).index, { ...PAGE, file: 'two', commented: new Set() });
}

const textOf = (element) => element?.childNodes[0].data;
const gapBetween = ({ gap }) => [textOf(gap?.above), textOf(gap?.below)];

test('after an edit that moved a text, its comment stays between the texts that stayed', () => {
  const before = ['Intro', 'Rent', 'Food', 'Travel', 'Outro'];
  const after = ['Intro', 'Food', 'Travel', 'Rent', 'Outro'];
  assert.deepEqual(gapBetween(findAfterEdit(before, 1, after)), ['Intro', 'Food']);
  assert.equal(textOf(findAfterEdit(before, 2, after).element), 'Food', 'what stayed has its own');
});

test('after an edit that moved a whole part, a comment inside it stays where the part stood', () => {
  const part = ['Costs', 'Rent', 'Food'];
  const rest = ['Risks', 'The rollback is slow', 'The queue is full', 'The cache is cold'];
  const found = findAfterEdit(['Plan', ...part, ...rest, 'End'], 2, ['Plan', ...rest, ...part, 'End']);
  assert.deepEqual(gapBetween(found), ['Plan', 'Risks']);
});

test('after an edit, other words on the spot are the thing, though its own words are elsewhere now', () => {
  const before = ['Draft', 'Save', 'Discard', 'Settings', 'Reset', 'Apply'];
  const after = ['Draft', 'Save', 'Send', 'Settings', 'Reset', 'Discard', 'Apply'];
  const found = findAfterEdit(before, 2, after);
  assert.equal(found.gap, undefined);
  assert.equal(textOf(found.element), 'Send');
});

test('after an edit that rewrote the lines around it too, the new line in its place is the thing', () => {
  const before = ['Intro', 'Save the draft', 'Discard', 'Reset all fields', 'Outro'];
  const after = ['Intro', 'Save it now', 'Send', 'Reset the form', 'Outro', 'Discard'];
  assert.equal(textOf(findAfterEdit(before, 2, after).element), 'Send');
});

test('after an edit that undid a rewording, what the thing said before is the thing, though it was elsewhere too', () => {
  const reworded = ['Draft', 'Save', 'Send', 'Settings', 'Reset', 'Discard', 'Apply'];
  const undone = ['Draft', 'Save', 'Discard', 'Settings', 'Reset', 'Apply'];
  const gap = findAfterEdit(reworded, 2, undone);
  assert.deepEqual(gapBetween(gap), ['Save', 'Settings'], 'a text that never was the thing');
  const found = findAfterEdit(reworded, 2, undone, ['Discard']);
  assert.equal(textOf(found.element), 'Discard');
});

test('a thing that is gone stands as far down its gap as it stood between the things that stayed', () => {
  const before = ['Intro', 'Aaaa', 'Bbbb', 'Cccc', 'Outro'];
  const after = ['Intro', 'Something else', 'Outro'];
  assert.equal(findAfterEdit(before, 1, after).gap.y, 1 / 6);
  assert.equal(findAfterEdit(before, 3, after).gap.y, 5 / 6);
  assert.equal(findAfterEdit(['Intro', 'Aaaa', 'Outro'], 1, ['Intro', 'Outro']).gap.y, 1 / 2);
});

test('the pin of a thing that is gone stands its share of the way down from the one above to the one below', () => {
  const main = { ...elementOfNodes('main', []), contains: () => true };
  const paragraph = (top, bottom) => ({
    ...elementOfNodes('p', []),
    parentElement: main,
    getBoundingClientRect: () => ({ ...BOX, top, bottom }),
  });
  const [above, below] = [paragraph(80, 100), paragraph(400, 420)];
  const gap = { above, below, x: 0.5, y: 0.25, isBesideBefore: false };
  assert.equal(pointInGap({ gap }).y, 175);
});

const pageOf = (file) => ({ file, isWritten: () => true, commented: new Set() });
const THREE = ['Rent', 'Food and drinks', 'Travel'];
const lookFor = ({ source, memory, pieces }, { index }, file) =>
  findAgain(thingFrom({ source, memory }, structuredClone(pieces)), index, pageOf(file));
const gapTexts = ({ gap: { above, below, ...rest } }) => ({
  ...rest,
  above: above?.childNodes[0].data,
  below: below?.childNodes[0].data,
});

test('one of several alike is found as unsure by whoever is told so, and by no one else', () => {
  const page = pageSaying('Rent', 'Food', 'Food', 'Travel');
  const taken = structuredClone(rememberOn(page, { element: page.paragraphs[2] }));
  const told = structuredClone(asUnsure(taken));
  const foundBy = (taking) => {
    const hit = lookFor(taking, page, 'one');
    assert.equal(hit.element, page.paragraphs[2]);
    return [hit.isUnsure, hit.isSure];
  };
  assert.deepEqual(foundBy(taken), [false, true]);
  assert.deepEqual(foundBy(told), [true, false]);
});

// A thing remembered on state one, removed on state two, and where it stood there.
function removed(index = 1) {
  const before = pageSaying(...THREE);
  const taken = structuredClone(rememberOn(before, { element: before.paragraphs[index] }));
  const now = pageSaying(...THREE.toSpliced(index, 1));
  const gap = lookFor(taken, now, 'two');
  const stood = structuredClone(rememberStood(gap, taken.memory, now.index, pageOf('two')));
  return { taken, gap, stood };
}

test('where a removed thing stood gives the same gap again, on the same state alone', () => {
  const { taken, gap, stood } = removed();
  assert.deepEqual(gapTexts(gap), { above: 'Rent', below: 'Travel', x: 0.1, y: 0.5, isBesideBefore: true });
  assert.equal(stood.source, 'two');
  assert.deepEqual(stood.memory, {
    box: null,
    stood: { before: 0, after: 1, y: gap.gap.y },
    x: taken.memory.x,
    isBesideBefore: taken.memory.isBesideBefore,
    was: [],
  });
  assert.equal(isMemory(stood.memory, stood.pieces), true);
  const found = lookFor(stood, pageSaying('Rent', 'Travel'), 'two');
  assert.deepEqual(gapTexts(found), gapTexts(gap));
  assert.equal(lookFor(stood, pageSaying('Rent', 'Travel'), 'three'), null);
});

test('where a removed thing stood at an edge has one neighbour', () => {
  const { stood } = removed(0);
  assert.equal(stood.memory.stood.before, null);
  const found = lookFor(stood, pageSaying('Food and drinks', 'Travel'), 'two');
  assert.deepEqual(gapTexts(found), {
    above: undefined,
    below: 'Food and drinks',
    x: stood.memory.x,
    y: stood.memory.stood.y,
    isBesideBefore: stood.memory.isBesideBefore,
  });
});

test('where a removed thing stood is not shown when a neighbour is not there once', () => {
  const { stood } = removed();
  assert.equal(lookFor(stood, pageSaying('Rent', 'Books'), 'two'), null);
  assert.equal(lookFor(stood, pageSaying('Rent', 'Travel', 'Rent'), 'two'), null);
});

test('what people commented on includes what a thing said before, as where it stood keeps it', () => {
  const { stood } = removed();
  const memory = { ...stood.memory, was: ['Food'] };
  const thing = thingFrom({ source: 'two', memory }, stood.pieces);
  assert.deepEqual([...commentedBy([thing])], ['Food']);
});

test('where a thing stood that is damaged is no memory', () => {
  const { stood } = removed();
  const { memory, pieces } = stood;
  const ends = memory.stood;
  const changes = [
    { box: 1 },
    { was: null },
    { was: [1] },
    { x: null },
    { isBesideBefore: 1 },
    { stood: null },
    { stood: {} },
    { stood: { ...ends, before: -1 } },
    { stood: { ...ends, before: '0' } },
    { stood: { ...ends, after: 2 } },
    { stood: { ...ends, after: undefined } },
    { stood: { ...ends, y: null } },
    { stood: { before: null, after: null, y: 0.5 } },
  ];
  for (const change of changes) {
    assert.equal(isMemory({ ...memory, ...change }, pieces), false, JSON.stringify(change));
  }
  for (const field of Object.keys(memory)) {
    const rest = Object.fromEntries(Object.entries(memory).filter(([name]) => name !== field));
    assert.equal(isMemory(rest, pieces), false, field);
  }
});

// What a collaborator's browser could send to keep the owner's busy. Compared piece by piece, each takes many seconds.
const filled = (count, item) => Array.from({ length: count }, () => item);
const madeUp = (fields) => ({
  box: null,
  words: '',
  quote: null,
  start: 0,
  layer: 0,
  ups: filled(fields.to - fields.from, 0),
  groups: [],
  was: [],
  x: 0,
  isBesideBefore: false,
  ...fields,
});
const NEW_LINES = Array.from({ length: 2000 }, (_, line) => `New line ${line}`);
const NINE_THOUSAND_WORDS = Array.from({ length: 9000 }, (_, count) => `w${count}`).join(' ');
const MADE_UP = {
  'a letter that is there half a million times': {
    pieces: [['q'.repeat(500_000), false, false], ...filled(30_000, ['b', false, false])],
    memory: madeUp({ from: 0, to: 1, quote: 'q' }),
  },
  'words that nearly repeat': {
    pieces: [['q'.repeat(900_000), false, false]],
    memory: madeUp({ from: 0, to: 1, quote: 'q'.repeat(30_000) }),
  },
  'thirty thousand pictures': { pieces: filled(60_000, ['', true, false]), memory: madeUp({ from: 0, to: 30_000 }) },
  'the same line all over': {
    pieces: [['First', false, false], ...filled(50_000, ['x', false, false]), ['Last', false, false]],
    memory: madeUp({ from: 2, to: 30_000, start: 6 }),
  },
  'more words than a line has': {
    pieces: ['First', 'Sum', 'Gone', 'Last'].map((key) => [key, false, false]),
    memory: madeUp({ from: 1, to: 2, start: 5, words: NINE_THOUSAND_WORDS }),
  },
};

test('a made-up comment does not hold up the page', async (t) => {
  const made = Object.entries(MADE_UP);
  for (const [name, { pieces, memory }] of made) {
    await t.test(name, () => {
      const page = pageSaying('First', ...NEW_LINES, 'Last');
      assert.equal(isMemory(memory, pieces), true);
      const started = performance.now();
      lookFor({ source: 'one', memory, pieces }, page, 'two');
      assert.ok(performance.now() - started < 3000);
    });
  }
});
