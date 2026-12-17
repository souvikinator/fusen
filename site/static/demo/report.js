import { html } from '/_fusen/vendor/htm-preact.js';
import { Cursors, Pins, useReview } from './threads.js';

function Part({ name, tag = 'div', className = '', children }) {
  const { state } = useReview();
  return html`
    <${tag} class="part ${className} ${state.changed.includes(name) ? 'changed' : ''}" data-part=${name}>
      ${children}
      <${Pins} part=${name} />
      <${Cursors} part=${name} />
    </${tag}>
  `;
}

function Stat({ name, value, label, isBad = false }) {
  return html`<${Part} name=${name} className="stat"><b class=${isBad ? 'bad' : ''}>${value}</b><span>${label}</span></${Part}>`;
}

const Chart = () => html`
  <svg class="plot" viewBox="0 0 300 92" role="img" aria-label="p99 latency from 13:30 to 16:00, peaking at 2.4 s around 15:00">
    <path class="grid" d="M22 10H296M22 40H296M22 70H296" />
    <text x="0" y="13">2.4s</text><text x="0" y="43">1.2s</text><text x="0" y="73">0.4s</text>
    <path class="line" d="M24 70L80 69L104 66L124 50L148 18L168 12L186 22L204 52L222 68L294 69" />
    <text x="24" y="88">13:30</text><text x="110" y="88">14:30</text><text x="196" y="88">15:30</text>
    <text x="272" y="88">16:00</text>
  </svg>
`;

export function Report() {
  const { state } = useReview();
  const isEdited = (name) => state.edited.includes(name);
  return html`
    <article class="report">
      <div class="kicker">Incident review</div>
      <${Part} name="title" tag="h3">Checkout latency spike, 12 Nov 2026</${Part}>
      <${Part} name="meta" tag="p" className="byline">
        p99 latency on POST /checkout, 14:02 to 15:40 UTC. Written from traces and deploy logs.
      </${Part}>
      <h4>What happened</h4>
      <${Part} name="cause" tag="p">
        Release 4.12 added a stock check (stock_check${isEdited('cause') && ', fixed in 4.12.1'}) to the cart. The
        database queue grew through the lunchtime peak because large carts ran one query per item instead of one per
        cart.
      </${Part}>
      <div class="stats">
        <${Stat} name="p99" value="2.4 s" label="p99 at the peak (p50 640 ms)" isBad />
        <${Stat} name="mins" value="98 min" label="until the rollback finished" />
        <${Stat} name="timeouts" value="1.8%" label="checkouts that timed out" />
      </div>
      <${Part} name="chart" className="chart"><${Chart} /></${Part}>
    </article>
  `;
}
