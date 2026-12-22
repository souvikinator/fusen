// A Playwright reporter that keeps dist/e2e-status.html: each run updates the cells it ran and keeps the rest.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { binary } from '../lib/sandbox.js';
import { statusPage } from './status-page.js';

const dist = fileURLToPath(new URL('../../dist/', import.meta.url));
const stored = path.join(dist, 'e2e-status.json');
const files = path.join(dist, 'e2e-status-files');
const TERMINAL_TAIL = 30;

// What a failure needs to be read later: the next run clears Playwright's own output folder.
function evidence(result, key) {
  const attached = (test) => result.attachments.find((attachment) => attachment.path && test(attachment));
  const screenshot = attached((attachment) => attachment.contentType === 'image/png');
  const video = attached((attachment) => attachment.name === 'video');
  const terminal = attached((attachment) => attachment.name === 'terminal-0.txt');
  const kept = { error: stripVTControlCharacters(result.error?.message ?? result.status) };
  if (screenshot) {
    kept.screenshot = fs.readFileSync(screenshot.path, 'base64');
  }
  if (video) {
    fs.mkdirSync(files, { recursive: true });
    fs.copyFileSync(video.path, path.join(files, `${key}.webm`));
    kept.video = `e2e-status-files/${key}.webm`;
  }
  if (terminal) {
    const lines = fs.readFileSync(terminal.path, 'utf8').split('\n');
    kept.terminal = lines
      .filter((line) => line.trim())
      .slice(-TERMINAL_TAIL)
      .join('\n');
  }
  return kept;
}

export default class StatusReporter {
  startedAt;
  build;

  // `tables` are the parts of the page: each has a title and the columns, by project name, whose cases it lists.
  constructor({ tables }) {
    this.tables = tables;
    this.rows = fs.existsSync(stored) ? JSON.parse(fs.readFileSync(stored, 'utf8')) : [];
  }

  onBegin() {
    this.startedAt = Date.now();
    // The version alone can't tell two builds with uncommitted changes apart.
    const print = createHash('sha256').update(fs.readFileSync(binary)).digest('hex').slice(0, 6);
    this.build = `${execFileSync(binary, ['--version'], { encoding: 'utf8' }).trim()} (${print})`;
  }

  onTestEnd(test, result) {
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
  }

  onEnd() {
    const rows = this.rows.toSorted((a, b) => a.area.localeCompare(b.area));
    const run = { at: this.startedAt, duration: Date.now() - this.startedAt, build: this.build };
    fs.mkdirSync(dist, { recursive: true });
    fs.writeFileSync(stored, JSON.stringify(rows));
    fs.writeFileSync(path.join(dist, 'e2e-status.html'), statusPage({ tables: this.tables, rows, run }));
  }
}
