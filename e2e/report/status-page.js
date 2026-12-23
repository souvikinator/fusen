// The HTML of the status grid: cases down, agents and modes across, the last result in each cell. During a run,
// `run.live` has the number of tests and the ones running now, and the page reloads itself.
const MARKS = { passed: '✓', failed: '✕', timedOut: '✕', interrupted: '✕', skipped: '–' };

const escape = (text) =>
  String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

const when = (at) => new Date(at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });

const minutes = (ms) => `${(ms / 60_000).toFixed(1)} min`;

const isRunningNow = (run, title, column) =>
  run.live?.running.some((test) => test.title === title && test.column === column.id);

// From an older build, or not reached yet by the run that is going on.
const isOld = (cell, run) => cell.build !== run.build || (run.live !== undefined && cell.at < run.at);

const isFailure = (cell) => MARKS[cell.status] === '✕';

const anchor = (row, column) => `f-${row.replaceAll(/[^a-z0-9]+/gi, '-')}-${column}`.toLowerCase();

function cellHTML({ row, column, cell, run }) {
  if (isRunningNow(run, row, column)) {
    return '<td class="running" title="running now">●</td>';
  }
  if (cell === undefined) {
    return column.isByHand
      ? '<td class="none" title="tested by hand">✋</td>'
      : '<td class="none" title="not run">·</td>';
  }
  const old = isOld(cell, run) ? ' old' : '';
  const about = [
    cell.why ?? cell.status,
    `${(cell.duration / 1000).toFixed(1)} s`,
    when(cell.at),
    cell.version,
    cell.build,
  ];
  const title = about.filter(Boolean).join(', ');
  const mark = MARKS[cell.status];
  const inside = isFailure(cell) ? `<a href="#${anchor(row, column.id)}">${mark}</a>` : mark;
  return `<td class="${isFailure(cell) ? 'fail' : cell.status}${old}" title="${escape(title)}">${inside}</td>`;
}

function failureHTML({ row, column, cell }) {
  const bug = cell.bug ? `<p class="bug">Known bug: ${escape(cell.bug)}</p>` : '';
  const shot = cell.screenshot
    ? `<img alt="The page when it failed" src="data:image/png;base64,${cell.screenshot}">`
    : '';
  const video = cell.video ? `<p><a href="${escape(cell.video)}">Video</a></p>` : '';
  const texts = cell.texts.map(({ name, text }) => `<p>${escape(name)}</p><pre>${escape(text)}</pre>`).join('');
  return `<details id="${anchor(row, column.id)}">
<summary><b>${escape(column.label)}</b>: ${escape(row)}</summary>
${bug}<pre>${escape(cell.error)}</pre>${video}${shot}${texts}
</details>`;
}

// The version its newest result came from, since what an agent does depends on it.
function headHTML({ column, rows }) {
  const cells = rows.map((row) => row.cells[column.id]).filter(Boolean);
  const version = cells.toSorted((a, b) => b.at - a.at)[0]?.version;
  return `<th>${escape(column.label)}${version ? `<small>${escape(version)}</small>` : ''}</th>`;
}

function tableHTML({ table, rows, run }) {
  const { title, columns } = table;
  const own = rows.filter((row) => columns.some((column) => row.cells[column.id]));
  const body = [];
  let area = '';
  for (const row of own) {
    if (row.area !== area) {
      area = row.area;
      body.push(`<tr class="area"><th colspan="${columns.length + 1}">${escape(area)}</th></tr>`);
    }
    const cells = columns.map((column) => cellHTML({ row: row.title, column, cell: row.cells[column.id], run }));
    body.push(`<tr><th>${escape(row.title)}</th>${cells.join('')}</tr>`);
  }
  const head = columns.map((column) => headHTML({ column, rows: own })).join('');
  return `<h2>${escape(title)}</h2>
<div class="scroll"><table><thead><tr><th>Case</th>${head}</tr></thead><tbody>${body.join('\n')}</tbody></table></div>`;
}

const STYLE = `
:root { color-scheme: light dark; --line: #8884; --pass: #1a7f37; --fail: #cf222e; }
body { font: 14px/1.4 system-ui, sans-serif; margin: 24px auto; max-width: 1100px; padding: 0 16px; }
h1 { font-size: 20px; margin: 0 0 4px; } h2 { font-size: 16px; margin: 24px 0 8px; } .sub { opacity: .7; margin: 0 0 16px; }
.scroll { overflow-x: auto; } table { border-collapse: collapse; }
th, td { border: 1px solid var(--line); padding: 5px 8px; }
thead th { font-size: 12px; vertical-align: bottom; min-width: 64px; } thead small { display: block; font-weight: 400; opacity: .6; }
tbody th { text-align: left; font-weight: 400; min-width: 180px; position: sticky; left: 0; background: Canvas; }
tr.area th { font-weight: 600; text-transform: capitalize; }
td { text-align: center; font-weight: 700; }
td.passed { color: var(--pass); background: #1a7f3718; } td.fail { background: #cf222e22; }
td.fail a { color: var(--fail); display: block; text-decoration: none; } td.none { opacity: .35; font-weight: 400; }
td.old { opacity: .4; } td.running { color: #bf8700; background: #bf870022; }
header { position: sticky; top: 0; z-index: 1; padding: 12px 0; background: Canvas; border-bottom: 1px solid var(--line); }
header ul { margin: 6px 0 0; padding: 0; list-style: none; } header li::before { content: '● '; color: #bf8700; }
progress { width: 100%; accent-color: var(--pass); }
details { margin: 8px 0; border: 1px solid var(--line); border-radius: 6px; padding: 8px 12px; }
details:target { border-color: var(--fail); } summary { cursor: pointer; }
pre { white-space: pre-wrap; overflow-wrap: anywhere; font-size: 12px; } img { max-width: 100%; border: 1px solid var(--line); }
.bug { color: var(--fail); font-weight: 600; } .problem { border-left: 3px solid var(--fail); padding: 8px 12px; }`;

// How far the run is, and what it is doing.
function liveHTML({ run, cells, columns }) {
  const done = cells.filter(({ cell }) => cell.at >= run.at);
  const failed = done.filter(({ cell }) => isFailure(cell)).length;
  const now = run.live.running.map(({ title, column }) => {
    const { label } = columns.find(({ id }) => id === column);
    return `<li><b>${escape(label)}</b>: ${escape(title)}</li>`;
  });
  return `<header><h1>Running: ${done.length} of ${run.live.total} done, ${failed} failed</h1>
<progress max="${run.live.total}" value="${done.length}"></progress>
<ul>${now.join('')}</ul></header>
<script>
// Not while you read a failure: reloading would close it.
setInterval(() => document.querySelector('details[open]') ?? location.reload(), 2000);
</script>`;
}

export function statusPage({ tables, rows, run }) {
  const columns = tables.flatMap((table) => table.columns);
  const cells = rows.flatMap((row) =>
    columns
      .filter((column) => row.cells[column.id])
      .map((column) => ({ row: row.title, column, cell: row.cells[column.id] })),
  );
  const failures = cells.filter(({ cell }) => isFailure(cell));
  const passed = cells.filter(({ cell }) => cell.status === 'passed').length;
  const problems = run.problems.map((problem) => `<pre class="problem">${escape(problem)}</pre>`).join('');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>fusen test status</title><style>${STYLE}</style></head><body>
${run.live ? liveHTML({ run, cells, columns }) : `<h1>fusen test status: ${passed} passed, ${failures.length} failed</h1>`}
<p class="sub">${run.live ? 'Started' : 'Last run'} ${when(run.at)}, ${minutes(run.duration)}, ${escape(run.build)}.
✓ passed · ✕ failed (click it) · – can’t be done with this agent (hover for why) · ✋ by hand · a dot: not run · ● running now · faded: from an older build${run.live ? ', or not reached yet' : ''}.</p>
${problems && `<h2>The run itself failed</h2>${problems}`}
${tables.map((table) => tableHTML({ table, rows, run })).join('\n')}
<h2>Failures</h2>
${failures.map((failure) => failureHTML(failure)).join('\n') || '<p>None.</p>'}
<script>
// A link to a closed block opens it.
addEventListener('hashchange', () => document.getElementById(location.hash.slice(1))?.setAttribute('open', ''));
</script>
</body></html>
`;
}
