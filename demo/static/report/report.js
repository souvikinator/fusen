// Draws the latency chart from the table of numbers below it, and shows them under the pointer.
const BOX = { left: 46, right: 586, top: 26, bottom: 222, width: 660 };
const MOST_MS = 2500;
const TIP_GAP = 14;

const plot = document.querySelector('.plot');
const chart = plot.querySelector('svg');
const hover = plot.querySelector('.hover');
const tip = plot.querySelector('.tip');
const rows = [...document.querySelector('#numbers').tBodies[0].rows].map(({ cells }) => ({
  time: cells[0].textContent,
  p99: Number(cells[1].textContent),
  p50: Number(cells[2].textContent),
}));

const STEP = (BOX.right - BOX.left) / (rows.length - 1);
const xOf = (position) => BOX.left + position * STEP;
const yOf = (ms) => BOX.bottom - (ms / MOST_MS) * (BOX.bottom - BOX.top);

for (const name of ['p99', 'p50']) {
  const points = rows.map((row, position) => `${xOf(position)} ${yOf(row[name])}`);
  chart.querySelector(`.line.${name}`).setAttribute('d', `M${points.join('L')}`);
}

function setAll(element, attributes) {
  for (const [name, value] of Object.entries(attributes)) {
    element.setAttribute(name, value);
  }
}

function show(position, scale) {
  const { time, ...values } = rows[position];
  const x = xOf(position);
  setAll(hover, { visibility: 'visible' });
  setAll(hover.querySelector('line'), { x1: x, x2: x });
  tip.querySelector('time').textContent = time;
  for (const [index, name] of ['p99', 'p50'].entries()) {
    setAll(hover.querySelector(`.${name}`), { cx: x, cy: yOf(values[name]) });
    tip.querySelectorAll('b')[index].textContent = `${values[name].toLocaleString('en-US')} ms`;
  }
  tip.hidden = false;
  tip.style.left = `${Math.min(x * scale + TIP_GAP, plot.clientWidth - tip.offsetWidth)}px`;
}

plot.addEventListener('pointermove', ({ clientX }) => {
  const { left, width } = chart.getBoundingClientRect();
  const scale = width / BOX.width;
  const position = Math.round(((clientX - left) / scale - BOX.left) / STEP);
  show(Math.min(Math.max(position, 0), rows.length - 1), scale);
});
plot.addEventListener('pointerleave', () => {
  setAll(hover, { visibility: 'hidden' });
  tip.hidden = true;
});

const tabs = [...document.querySelectorAll('[role=tab]')];
for (const tab of tabs) {
  tab.addEventListener('click', () => {
    for (const other of tabs) {
      other.setAttribute('aria-selected', String(other === tab));
      document.querySelector(`#${other.getAttribute('aria-controls')}`).hidden = other !== tab;
    }
  });
}
