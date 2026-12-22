// A Playwright reporter that keeps dist/e2e-status.html: each run updates the cells it runs, as it goes, and keeps the
// rest.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { binary } from '../lib/sandbox.js';
import { statusPage } from './status-page.js';

const dist = fileURLToPath(new URL('../../dist/', import.meta.url));
// Another build has a grid of its own, so trying one never changes what the grid says about this one.
const grid = process.env.FUSEN_BIN ? 'e2e-status-other-build' : 'e2e-status';
const stored = path.join(dist, `${grid}.json`);
const files = path.join(dist, `${grid}-files`);
const TEXT_TAIL = 30;

const plain = (error) => error?.message && stripVTControlCharacters(error.message);

const tail = (text) =>
  text
    .split('\n')
    .filter((line) => line.trim())
    .slice(-TEXT_TAIL)
    .join('\n');

// What a failure needs to be read later: the next run clears Playwright's own output folder.
function evidence(result, key) {
  const attached = result.attachments.filter((attachment) => attachment.path);
  const screenshot = attached.find((attachment) => attachment.contentType === 'image/png');
  const video = attached.find((attachment) => attachment.name === 'video');
  // Every terminal, and what the agent and the model said to each other.
  const texts = attached
    .filter((attachment) => attachment.contentType === 'text/plain')
    .map(({ name, path: file }) => ({ name, text: tail(fs.readFileSync(file, 'utf8')) }));
  const kept = { error: plain(result.error) ?? result.status, texts };
  if (screenshot) {
    kept.screenshot = fs.readFileSync(screenshot.path, 'base64');
  }
  if (video) {
    fs.mkdirSync(files, { recursive: true });
    fs.copyFileSync(video.path, path.join(files, `${key}.webm`));
    kept.video = `${path.basename(files)}/${key}.webm`;
  }
  return kept;
}

export default class StatusReporter {
  startedAt;
  total;
  build;
  // What went wrong outside of any case, such as guard.js finding your own files changed.
  problems = [];
  // The tests that are running now, by their id.
  running = new Map();

  // `tables` are the parts of the page: each has a title and the columns, by project name, whose cases it lists.
  constructor({ tables }) {
    this.tables = tables;
    this.rows = fs.existsSync(stored) ? JSON.parse(fs.readFileSync(stored, 'utf8')) : [];
  }

  onBegin(config, suite) {
    this.total = suite.allTests().length;
    this.startedAt = Date.now();
    // The version alone can't tell two builds with uncommitted changes apart.
    const print = createHash('sha256').update(fs.readFileSync(binary)).digest('hex').slice(0, 6);
    this.build = `${execFileSync(binary, ['--version'], { encoding: 'utf8' }).trim()} (${print})`;
    this.save({ isOver: false });
  }

  onTestBegin(test) {
    this.running.set(test.id, { title: test.title, column: test.parent.project().name });
    this.save({ isOver: false });
  }

  onTestEnd(test, result) {
    this.running.delete(test.id);
    const column = test.parent.project().name;
    const area = path.basename(test.location.file, '.spec.js');
    let row = this.rows.find((found) => found.area === area && found.title === test.title);
    if (!row) {
      row = { area, title: test.title, cells: {} };
      this.rows.push(row);
    }
    const noted = (type) => test.annotations.findLast((annotation) => annotation.type === type)?.description;
    const cell = {
      status: result.status,
      duration: result.duration,
      at: Date.now(),
      build: this.build,
      version: result.annotations.find((annotation) => annotation.type === 'version')?.description,
    };
    const isFailure = !['passed', 'skipped'].includes(result.status);
    row.cells[column] = {
      ...cell,
      ...(result.status === 'skipped' && { why: noted('skip') }),
      ...(isFailure && { bug: noted('bug'), ...evidence(result, `${test.id}-${column}`) }),
    };
    this.save({ isOver: false });
  }

  onError(error) {
    this.problems.push(plain(error) ?? String(error.value));
  }

  onEnd() {
    this.save({ isOver: true });
  }

  save({ isOver }) {
    const rows = this.rows.toSorted((a, b) => a.area.localeCompare(b.area));
    const run = {
      at: this.startedAt,
      duration: Date.now() - this.startedAt,
      build: this.build,
      problems: this.problems,
      ...(!isOver && { live: { total: this.total, running: this.running.values().toArray() } }),
    };
    fs.mkdirSync(dist, { recursive: true });
    fs.writeFileSync(stored, JSON.stringify(rows));
    // Swapped in whole, since an open page may reload at any moment.
    const page = path.join(dist, `${grid}.html`);
    fs.writeFileSync(`${page}.new`, statusPage({ tables: this.tables, rows, run }));
    fs.renameSync(`${page}.new`, page);
  }
}
