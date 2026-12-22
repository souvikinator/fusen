import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  dayOf,
  folderName,
  listPages,
  neighbourOf,
  newCount,
  onlinePlaces,
  selectedIn,
  stepFrom,
  tileColor,
  whenLabel,
} from '../web/overlay/pages.js';

const NOW = new Date(2026, 11, 13, 15, 0).getTime();
const at = (day, hour) => new Date(2026, 11, day, hour, 0).toISOString();

const page = (id, fields) => ({
  id,
  title: `Page ${id}`,
  file: `/work/${id}.html`,
  folder: '~/work/hr',
  activeAt: at(13, 9),
  live: [],
  open: 0,
  fresh: 0,
  unanswered: 0,
  agent: { state: 'offline' },
  ...fields,
});

const PAGES = [
  page('here', { activeAt: at(13, 8), open: 2 }),
  page('fx', { folder: '~/work/narad', activeAt: at(13, 11), fresh: 3, agent: { state: 'working' } }),
  page('route', { folder: '~/work/narad', activeAt: at(13, 10), agent: { state: 'listening' } }),
  page('plan', { title: 'hr.tal.club build plan', activeAt: at(12, 18), live: ['cloudflare'] }),
  page('role', { activeAt: at(10, 12), file: '/work/role-page.html', open: 1, unanswered: 1 }),
];

const options = (fields) => ({
  hereId: 'here',
  query: '',
  filter: 'all',
  view: 'recent',
  folded: [],
  now: NOW,
  ...fields,
});

const shape = (layout) => layout.blocks.map((block) => [block.label, block.items.map((item) => item.id)]);

test('a page has news when someone wrote after the tab last looked, or in a thread it never saw', () => {
  const heard = [
    { id: 'c_1', at: '2026-12-13T10:00:00Z' },
    { id: 'c_2', at: '2026-12-13T11:00:00Z' },
    { id: 'c_3', at: '2026-12-13T12:00:00Z' },
  ];
  assert.equal(newCount(heard, { c_1: '2026-12-13T10:00:00Z', c_2: '2026-12-13T10:30:00Z' }), 2);
  assert.equal(newCount(heard, null), 0, 'a page never opened here counts everything as read, as its tab does');
  assert.equal(newCount([], {}), 0);
});

test('Recent puts this page first, then the others by day, newest first', () => {
  const layout = listPages(PAGES, options());
  assert.deepEqual(shape(layout), [
    ['This page', ['here']],
    ['Today', ['fx', 'route']],
    ['Yesterday', ['plan']],
    ['Earlier', ['role']],
  ]);
  assert.deepEqual(layout.order, ['here', 'fx', 'route', 'plan', 'role']);
  assert.deepEqual(layout.counts, { all: 5, needs: 2, shared: 1 });
});

test('search looks at titles, files and folders, and the counts follow it', () => {
  assert.deepEqual(listPages(PAGES, options({ query: '  TAL.club ' })).order, ['plan']);
  assert.deepEqual(listPages(PAGES, options({ query: 'role-page' })).order, ['role']);
  const narad = listPages(PAGES, options({ query: 'narad' }));
  assert.deepEqual(narad.order, ['fx', 'route']);
  assert.deepEqual(narad.counts, { all: 2, needs: 1, shared: 0 });
  assert.deepEqual(listPages(PAGES, options({ query: 'nothing like it' })).blocks, []);
});

test('Needs you is news or a No answer thread, not open comments alone; Shared is a live link', () => {
  assert.deepEqual(listPages(PAGES, options({ filter: 'needs' })).order, ['fx', 'role']);
  assert.deepEqual(listPages(PAGES, options({ filter: 'shared' })).order, ['plan']);
});

test('only a page published online has to come down before it can be removed; a wifi link just stops', () => {
  assert.deepEqual(onlinePlaces(page('a', { live: ['wifi', 'cloudflare', 'gist'] })), ['cloudflare', 'gist']);
  assert.deepEqual(onlinePlaces(page('b', { live: ['wifi'] })), []);
  assert.deepEqual(onlinePlaces(page('c')), []);
});

test('Projects groups by folder, newest project first, with its liveliest agent', () => {
  const layout = listPages(PAGES, options({ view: 'projects' }));
  assert.deepEqual(shape(layout), [
    ['narad', ['fx', 'route']],
    ['hr', ['here', 'plan', 'role']],
  ]);
  assert.deepEqual(
    layout.blocks.map((block) => [block.folder, block.state]),
    [
      ['~/work/narad', 'working'],
      ['~/work/hr', 'offline'],
    ],
  );
});

test('a folded project keeps its heading but its rows leave the arrow keys, until a search', () => {
  const folded = listPages(PAGES, options({ view: 'projects', folded: ['~/work/narad'] }));
  assert.equal(folded.blocks[0].isFolded, true);
  assert.deepEqual(folded.order, ['here', 'plan', 'role']);
  const searched = listPages(PAGES, options({ view: 'projects', folded: ['~/work/narad'], query: 'work' }));
  assert.deepEqual(searched.order, ['fx', 'route', 'here', 'plan', 'role']);
});

test('the lit row stays where it was asked, else lands on the first page that is not this one', () => {
  const order = ['here', 'fx', 'route'];
  assert.equal(selectedIn(order, 'route', 'here'), 'route');
  assert.equal(selectedIn(order, 'gone', 'here'), 'fx');
  assert.equal(selectedIn(['here'], '', 'here'), 'here');
  assert.equal(selectedIn([], '', 'here'), '');
});

test('arrow keys wrap, and a removed row hands over to the next one', () => {
  const order = ['a', 'b', 'c'];
  assert.equal(stepFrom(order, 'c', 1), 'a');
  assert.equal(stepFrom(order, 'a', -1), 'c');
  assert.equal(stepFrom(order, 'b', 1), 'c');
  assert.equal(stepFrom([], '', 1), '');
  assert.equal(neighbourOf(order, 'a'), 'b');
  assert.equal(neighbourOf(order, 'c'), 'b');
  assert.equal(neighbourOf(['a'], 'a'), '');
});

test('times read as today, yesterday or a date', () => {
  assert.equal(dayOf(at(13, 0), NOW), 'today');
  assert.equal(dayOf(new Date(2026, 11, 12, 23, 59).toISOString(), NOW), 'yesterday');
  assert.equal(dayOf(at(12, 0), NOW), 'yesterday');
  assert.equal(dayOf(new Date(2026, 11, 11, 23, 59).toISOString(), NOW), 'earlier');
  assert.equal(whenLabel(at(12, 9), NOW), 'Yesterday');
  assert.match(whenLabel(at(13, 9), NOW), /9/);
  assert.match(whenLabel(at(9, 9), NOW), /9/);
  assert.match(whenLabel(new Date(2025, 5, 1).toISOString(), NOW), /2025/);
});

test('a project is named for its last folder and keeps one colour', () => {
  assert.equal(folderName('~/projects/personal/fusen'), 'fusen');
  assert.equal(folderName('C:\\work\\hr\\'), 'hr');
  assert.equal(folderName('~'), '~');
  assert.equal(tileColor('~/work/hr'), tileColor('~/work/hr'));
  assert.match(tileColor('~/work/narad'), /^#[\da-f]{6}$/);
});
