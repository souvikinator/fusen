import { pinsOf } from '../lib/pins.js';
import { expect, test } from '../lib/web-fixtures.js';

const WIDE = { width: 1280, height: 800 };
const NARROW = { width: 800, height: 800 };
const SPOT_HIDDEN = 'Its spot isn’t on the page now';

const lines = (count) =>
  Array.from({ length: count }, (_unused, at) => `<p id="line${at + 1}">Line ${at + 1} ships the batch.</p>`).join('');

const BOXES = `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><title>Boxes</title>
<style>
  body { margin: 24px; font: 16px/24px system-ui; }
  p { margin: 0; }
  #faded.away { opacity: 0; }
  @media (max-width: 900px) { #desk { display: none; } }
  .tall { height: 900px; }
  #log { height: 120px; overflow: auto; border: 1px solid #999; }
  #slides { display: flex; width: 320px; overflow-x: auto; scroll-snap-type: x mandatory; border: 1px solid #999; }
  #slides section { flex: 0 0 320px; height: 90px; scroll-snap-align: start; }
  #code { width: 320px; overflow-x: auto; white-space: pre; border: 1px solid #999; margin: 0; }
  #rtl { direction: rtl; display: flex; width: 320px; overflow-x: auto; border: 1px solid #999; }
  #rtl span { flex: 0 0 200px; }
  #outer { height: 140px; overflow: auto; border: 1px solid #999; }
  #inner { width: 300px; overflow-x: auto; white-space: nowrap; }
</style>
<p id="top">Above everything else on the page.</p>
<details id="more"><summary>More numbers</summary><p id="inside">Text in the closed section.</p></details>
<button id="fade">Fade</button>
<p id="faded">This line can fade away.</p>
<p id="desk">Only on a wide screen.</p>
<div class="tall"></div>
<div id="log">${lines(40)}</div>
<div id="slides"><section>Slide one</section><section>Slide two</section><section id="third">Slide three holds the totals.</section></div>
<pre id="code">const delivered = orders.filter((order) =&gt; order.state === 'delivered' &amp;&amp; order.region === 'north');</pre>
<div id="rtl"><span>ראשון</span><span>שני</span><span>שלישי</span><span id="far">last one</span></div>
<details id="nest"><summary>Nested boxes</summary>
  <div id="outer"><div class="tall"></div><div id="inner">A very long row of cards that goes on and on past the edge, up to card eight at the far end.</div></div>
</details>
<div class="tall"></div>
<script>
  document.getElementById('fade').addEventListener('click', () => document.getElementById('faded').classList.toggle('away'));
</script>`;

const DECLARED = `<!doctype html><title>Hidden kinds</title>
<style>body { font: 16px system-ui; margin: 40px; }</style>
<div role="tablist">
  <button id="t-one" role="tab" aria-controls="p-one" aria-selected="true">One</button>
  <button id="t-two" role="tab" aria-controls="p-two" aria-selected="false">Two</button>
  <button id="t-three" role="tab" aria-selected="false">Three</button>
</div>
<div id="p-one" role="tabpanel"><p>The first panel.</p></div>
<div id="p-two" role="tabpanel" hidden><p id="by-controls">Named by aria-controls.</p>
  <details><summary>More</summary><p id="nested">Inside a closed section on a hidden tab.</p></details></div>
<div id="p-three" role="tabpanel" aria-labelledby="t-three" hidden><p id="by-label">Named by aria-labelledby.</p></div>
<div id="found" hidden="until-found"><p id="until-found">Hidden until found.</p></div>
<div id="loose" hidden><p id="nameless">Nothing names this panel.</p></div>
<script>
  for (const tab of document.querySelectorAll('[role=tab]')) {
    tab.addEventListener('click', () => {
      for (const other of document.querySelectorAll('[role=tab]')) {
        other.setAttribute('aria-selected', String(other === tab));
        document.getElementById('p-' + other.id.slice(2)).hidden = other !== tab;
      }
    });
  }
  document.getElementById('found').addEventListener('beforematch', () => { document.body.dataset.matched = 'yes'; });
</script>`;

const CONTROLS = `<!doctype html><title>Controls that name nothing</title>
<style>
  body { font: 16px/24px system-ui; margin: 40px; }
  [hidden] { display: none; }
  .fading { animation: fade 0.3s; }
  @keyframes fade { from { opacity: 0; } }
  #view { width: 320px; overflow: hidden; border: 1px solid #999; }
  #track { display: flex; transition: transform 0.3s; }
  #track section { flex: 0 0 320px; height: 80px; }
</style>
<button id="one-tab">First</button><button id="two-tab">Second</button>
<section id="one"><p>The first tab is open.</p></section>
<section id="two" hidden><p id="tucked">Only on the second tab.</p></section>
<div id="view"><div id="track">
  <section>Slide one</section><section>Slide two</section><section id="third">Slide three has the forecast.</section>
</div></div>
<button class="dot">1</button><button class="dot">2</button><button class="dot">3</button> <button id="next">Next</button>
<script>
  const show = (open) => {
    for (const id of ['one', 'two']) {
      const panel = document.getElementById(id);
      panel.hidden = id !== open;
      panel.classList.toggle('fading', id === open);
    }
  };
  document.getElementById('one-tab').addEventListener('click', () => show('one'));
  document.getElementById('two-tab').addEventListener('click', () => show('two'));
  let slide = 0;
  const go = (to) => {
    slide = to % 3;
    document.getElementById('track').style.transform = 'translateX(' + slide * -320 + 'px)';
    document.body.dataset.slide = String(slide + 1);
  };
  for (const [at, dot] of [...document.querySelectorAll('.dot')].entries()) {
    dot.addEventListener('click', () => go(at));
  }
  document.getElementById('next').addEventListener('click', () => go(slide + 1));
</script>`;

const STUCK = `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><title>Sticky</title>
<style>body{margin:0;font:16px/1.5 sans-serif} header,h2{position:sticky;margin:0;background:#eee}
header{top:0;height:60px} h2{top:60px} section p{height:500px;margin:0} #line{margin:20px} .tall{height:2000px}
#fix{position:fixed;left:200px;top:420px}</style>
<header id="banner">Banner</header>
<section><h2 id="head">Section heading</h2><p>Long section.</p></section>
<p id="line">A line like any other.</p><div class="tall"></div><button id="fix">Fixed button</button>`;

const STUCK_SPOTS = ['#banner', '#head', '#fix', '#line'];

const MOVING = `<!doctype html><title>Moving</title>
<style>
  body { font: 16px/24px system-ui; margin: 40px; }
  #rail { width: 500px; height: 40px; border: 1px solid #999; }
  #pill { display: inline-block; padding: 4px 12px; background: #ddd; animation: slide 4s linear infinite alternate; }
  @keyframes slide { to { transform: translateX(240px); } }
  #banner { height: 120px; background: #fe9; }
</style>
<div id="above"></div>
<div id="rail"><span id="pill">Sliding label</span></div>
<p id="under">This sentence sits under the rail.</p>
<button id="announce">Announce</button>
<script>
  document.getElementById('announce').addEventListener('click', () => {
    const banner = document.createElement('div');
    banner.id = 'banner';
    document.getElementById('above').append(banner);
  });
</script>`;

const WAITING = `<!doctype html><title>Waiting</title>
<style>
  body { font: 16px/24px system-ui; margin: 40px; }
  #hopper { display: inline-block; padding: 4px 12px; background: #ddd; }
  #hopper.hopping { animation: hop 4s linear forwards; }
  @keyframes hop { 0%, 50% { transform: none; } 100% { transform: translateX(240px); } }
</style>
<div><span id="hopper">Hopping label</span></div>
<button id="jump">Jump</button>
<script>
  document.getElementById('jump').addEventListener('click', () => document.getElementById('hopper').classList.add('hopping'));
</script>`;

const BUSY = `<!doctype html><title>Busy</title>
<style>
  body { font: 16px/24px system-ui; margin: 40px; }
  [hidden] { display: none; }
  #spinner { width: 16px; height: 16px; border: 2px solid #999; border-top-color: transparent; border-radius: 50%; animation: spin 1s linear infinite; }
  #bar { width: 10px; height: 6px; background: #6a6; }
  #bar.filling { animation: fill 600s linear forwards; }
  @keyframes spin { to { transform: rotate(360deg); } }
  @keyframes fill { to { width: 400px; } }
</style>
<div id="spinner"></div><div id="bar"></div>
<button id="fill">Fill</button><button id="one-tab">First</button><button id="two-tab">Second</button>
<section id="one"><p>The first tab is open.</p></section>
<section id="two" hidden><p id="tucked">Only on the second tab.</p></section>
<script>
  const show = (open) => {
    for (const id of ['one', 'two']) {
      document.getElementById(id).hidden = id !== open;
    }
  };
  const count = () => {
    globalThis.framesSinceOpened += 1;
    requestAnimationFrame(count);
  };
  document.getElementById('fill').addEventListener('click', () => document.getElementById('bar').classList.add('filling'));
  document.getElementById('one-tab').addEventListener('click', () => show('one'));
  document.getElementById('two-tab').addEventListener('click', () => {
    show('two');
    globalThis.framesSinceOpened = 0;
    requestAnimationFrame(count);
  });
</script>`;

const FRAMED = `<!doctype html><title>Framed</title>
<style>body { font: 16px/24px system-ui; margin: 24px; } iframe { display: block; border: 1px solid #999; }</style>
<p id="lead">A page with a mockup in a frame.</p>
<iframe id="mock" width="420" height="200" srcdoc="<!doctype html><style>body{margin:16px;font:16px/24px system-ui}.tall{height:700px}</style><p id='start'>The start of the mockup.</p><div class='tall'></div><p id='low'>The footer of the mockup.</p>"></iframe>`;

async function openPage(site, page, html) {
  await page.setViewportSize(WIDE);
  site.write('page.html', html);
  const review = await site.open('page.html');
  return { review, pins: pinsOf(review) };
}

const scrollBox = (review, selector, to) =>
  review.frame.locator(selector).evaluate((box, { left, top }) => box.scrollTo({ left, top, behavior: 'instant' }), to);

const scrollPageTo = (review, top) =>
  review.frame.locator('html').evaluate((_html, y) => globalThis.scrollTo({ top: y, behavior: 'instant' }), top);

const whenSlid = (review) =>
  review.frame
    .locator('#track')
    .evaluate((track) => Promise.all(track.getAnimations().map((animation) => animation.finished)));

async function commentOnWord(pins, selector, word, body) {
  const box = await pins.wordBox(selector, word);
  return pins.commentAt({ x: box.x + box.width / 2, y: box.y + box.height / 2 }, body);
}

async function commentInBoxes(review, pins) {
  const { frame } = review;
  await commentOnWord(pins, '#top', 'everything', 'Always in sight');
  await frame.locator('#more summary').click();
  await commentOnWord(pins, '#inside', 'closed', 'In the closed section');
  await frame.locator('#more summary').click();
  await commentOnWord(pins, '#faded', 'fade', 'On the fading line');
  await frame.locator('#fade').click();
  await commentOnWord(pins, '#desk', 'wide', 'On the wide screen note');
  await frame.locator('#line30').scrollIntoViewIfNeeded();
  await commentOnWord(pins, '#line30', 'batch', 'On line 30');
  await scrollBox(review, '#log', { left: 0, top: 0 });
  await scrollBox(review, '#slides', { left: 640, top: 0 });
  await commentOnWord(pins, '#third', 'totals', 'On slide three');
  await scrollBox(review, '#slides', { left: 0, top: 0 });
  await scrollBox(review, '#code', { left: 600, top: 0 });
  await commentOnWord(pins, '#code', 'north', 'On the end of the code');
  await scrollBox(review, '#code', { left: 0, top: 0 });
  await scrollBox(review, '#rtl', { left: -600, top: 0 });
  await commentOnWord(pins, '#far', 'last', 'At the far end, right to left');
  await scrollBox(review, '#rtl', { left: 0, top: 0 });
  await frame.locator('#nest summary').click();
  await scrollBox(review, '#outer', { left: 0, top: 900 });
  await scrollBox(review, '#inner', { left: 900, top: 0 });
  await commentOnWord(pins, '#inner', 'eight', 'On card eight');
  await frame.locator('#nest summary').click();
  await scrollPageTo(review, 0);
}

test('a pin shows only while its spot can be seen', async ({ site, page }) => {
  const { review, pins } = await openPage(site, page, BOXES);
  const { frame } = review;
  await commentInBoxes(review, pins);

  await expect(review.pins).toHaveText(['1', '4']);
  await page.getByRole('button', { name: /^Comments, 9 open/ }).click();
  const list = page.getByRole('dialog', { name: 'Comments' });
  await expect(list.getByRole('button', { name: 'On line 30' })).toBeVisible();
  await expect(list).not.toContainText('Can’t find this part');
  await page.keyboard.press('Escape');

  await page.setViewportSize(NARROW);
  await expect(review.pins).toHaveText(['1']);
  await page.setViewportSize(WIDE);
  await expect(review.pins).toHaveText(['1', '4']);

  await frame.locator('#more summary').click();
  await expect(review.pins).toHaveText(['1', '2', '4']);
  await pins.expectPinIn(2, () => pins.wordBox('#inside', 'closed'));
  await frame.locator('#fade').click();
  await expect(review.pins).toHaveText(['1', '2', '3', '4']);

  await frame.locator('#line30').scrollIntoViewIfNeeded();
  await expect(review.pins).toHaveText(['1', '2', '3', '4', '5']);
  await pins.expectPinIn(5, () => pins.wordBox('#line30', 'batch'));
  await frame.locator('#log').hover();
  await page.mouse.wheel(0, 48);
  await pins.expectPinIn(5, () => pins.wordBox('#line30', 'batch'));
  await page.mouse.wheel(0, 400);
  await expect(review.pin(5)).toHaveCount(0);

  await scrollBox(review, '#slides', { left: 640, top: 0 });
  await pins.expectPinIn(6, () => pins.wordBox('#third', 'totals'));
  await scrollBox(review, '#slides', { left: 320, top: 0 });
  await expect(review.pin(6)).toHaveCount(0);
});

test('picking a comment from the list opens and scrolls every box that holds its spot', async ({ site, page }) => {
  const { review, pins } = await openPage(site, page, BOXES);
  const { frame } = review;
  await commentInBoxes(review, pins);
  await review.open();
  await expect(review.pins).toHaveText(['1', '3', '4']);
  const expectShown = async (body, number, selector, word) => {
    await pins.pickFromList(body);
    await expect(review.card.locator('.tnum')).toHaveText(`#${number}`);
    await expect(review.pin(number)).toBeInViewport();
    await pins.expectPinIn(number, () => pins.wordBox(selector, word));
    await expect(review.card).not.toContainText(SPOT_HIDDEN);
  };

  await expectShown('In the closed section', 2, '#inside', 'closed');
  await expect(frame.locator('#more')).toHaveAttribute('open', '');
  await expectShown('On line 30', 5, '#line30', 'batch');
  await expectShown('On slide three', 6, '#third', 'totals');
  expect(await frame.locator('#slides').evaluate((box) => box.scrollLeft), 'the slides snapped to the third').toBe(640);
  await expectShown('On the end of the code', 7, '#code', 'north');
  await expectShown('At the far end, right to left', 8, '#far', 'last');
  await expectShown('On card eight', 9, '#inner', 'eight');
  await expect(frame.locator('#nest')).toHaveAttribute('open', '');
  await expectShown('Always in sight', 1, '#top', 'everything');

  await page.setViewportSize(NARROW);
  await pins.pickFromList('On the wide screen note');
  await expect(review.card).toContainText(SPOT_HIDDEN);
  await expect(review.pin(4)).toHaveCount(0);
});

test('picking a comment from the list shows what the page says how to show', async ({ site, page }) => {
  const { review, pins } = await openPage(site, page, DECLARED);
  const targets = {
    'by-controls': 'Named by aria-controls',
    nested: 'Inside a closed section',
    'by-label': 'Named by aria-labelledby',
    'until-found': 'Hidden until found',
    nameless: 'Nothing names this panel',
  };
  // Each comment was made while its part was shown: a part is remembered where it is clicked.
  for (const [id, words] of Object.entries(targets)) {
    await review.frame.locator(`#${id}`).evaluate((part) => {
      for (let box = part; box; box = box.parentElement) {
        box.removeAttribute('hidden');
        box.toggleAttribute('open', box.localName === 'details');
      }
    });
    await commentOnWord(pins, `#${id}`, words.split(' ', 1)[0], `About ${id}`);
  }
  await review.open();
  await expect(page.getByRole('button', { name: /^Comments, 5 open/ })).toBeVisible();
  await expect(review.pins).toHaveCount(0);

  for (const [at, id] of ['by-controls', 'nested', 'by-label', 'until-found'].entries()) {
    await review.open();
    await pins.pickFromList(`About ${id}`);
    await expect(review.frame.locator(`#${id}`), targets[id]).toBeVisible();
    await expect(review.card.locator('.tnum')).toHaveText(`#${at + 1}`);
    await expect(review.pin(at + 1)).toBeVisible();
    await expect(review.card).not.toContainText(SPOT_HIDDEN);
  }
  await expect(review.frame.locator('body')).toHaveAttribute('data-matched', 'yes');

  await review.open();
  await pins.pickFromList('About nameless');
  await expect(review.card).toContainText(SPOT_HIDDEN);
  await expect(review.frame.locator('#nameless')).toBeHidden();
});

test('a comment made behind a control that names nothing clicks that control again', async ({ site, page }) => {
  const { review, pins } = await openPage(site, page, CONTROLS);
  const { frame } = review;

  await frame.locator('#two-tab').click();
  const tucked = await commentOnWord(pins, '#tucked', 'second', 'Behind the second tab');
  await frame.locator('.dot').nth(2).click();
  await expect(frame.locator('body')).toHaveAttribute('data-slide', '3');
  await whenSlid(review);
  await pins.expectPinIn(1, () => pins.wordBox('#tucked', 'second'));
  const forecast = await commentOnWord(pins, '#third', 'forecast', 'On the third slide');
  expect(tucked.anchor.opens).toEqual(['#two-tab']);
  expect(forecast.anchor.opens).toHaveLength(1);

  await review.open();
  await expect(frame.locator('#tucked')).toBeHidden();
  await expect(review.pins).toHaveCount(0);

  await pins.pickFromList('Behind the second tab');
  await expect(frame.locator('#tucked')).toBeVisible();
  await pins.expectPinIn(1, () => pins.wordBox('#tucked', 'second'));
  await expect(review.card).toContainText('Behind the second tab');
  await expect(review.card).not.toContainText(SPOT_HIDDEN);

  await pins.pickFromList('On the third slide');
  await expect(frame.locator('body')).toHaveAttribute('data-slide', '3');
  await pins.expectPinIn(2, () => pins.wordBox('#third', 'forecast'));
  await expect(review.card).not.toContainText(SPOT_HIDDEN);

  await page.keyboard.press('Escape');
  await frame.locator('#one-tab').click();
  await expect(review.pins).toHaveText(['2']);
  await frame.locator('.dot').first().click();
  await expect(review.pins).toHaveCount(0);
});

test('a slide reached with Next alone is shown by moving the box the page moves', async ({ site, page }) => {
  const { review, pins } = await openPage(site, page, CONTROLS);
  const { frame } = review;
  await frame.locator('#next').click();
  await frame.locator('#next').click();
  await expect(frame.locator('body')).toHaveAttribute('data-slide', '3');
  await whenSlid(review);
  await commentOnWord(pins, '#third', 'forecast', 'Two steps of Next away');
  await pins.expectPinIn(1, () => pins.wordBox('#third', 'forecast'));

  await review.open();
  await expect(review.pins).toHaveCount(0);
  await pins.pickFromList('Two steps of Next away');

  await pins.expectPinIn(1, () => pins.wordBox('#third', 'forecast'));
  await expect(review.pin(1)).toBeInViewport();
  await expect(review.card).not.toContainText(SPOT_HIDDEN);
});

test('pins on sticky and fixed parts stay on them while scrolling, after a reload and on a narrow screen', async ({
  site,
  page,
}) => {
  site.write('sticky.html', STUCK);
  const review = await site.open('sticky.html');
  // On the first word of each: a pin stays with the words that were clicked, also where the window is narrower.
  for (const selector of STUCK_SPOTS) {
    await review.leave(selector, { on: selector, at: { x: 0.04, y: 0.5 }, mode: 'Comment' });
  }
  await review.open();
  await expect(review.pins).toHaveCount(STUCK_SPOTS.length);
  const offsetOf = async (number) => {
    const pin = await review.pin(number).boundingBox();
    const target = await review.frame.locator(STUCK_SPOTS[number - 1]).boundingBox();
    return [Math.round(pin.x - target.x), Math.round(pin.y - target.y)];
  };
  const measure = () => Array.fromAsync([1, 2, 3, 4], (number) => offsetOf(number));
  const atTop = await measure();
  const stays = async (numbers, places) => {
    for (const number of numbers) {
      await expect(async () => {
        expect(await offsetOf(number), `pin ${number}`).toEqual(places[number - 1]);
      }).toPass();
    }
  };
  const top = async (selector) => {
    const box = await review.frame.locator(selector).boundingBox();
    return box.y;
  };

  await scrollPageTo(review, 40);
  await stays([1, 2, 3, 4], atTop);
  await scrollPageTo(review, 900);
  await expect.poll(() => top('#head')).toBeLessThan(0);
  await stays([1, 2, 3], atTop);
  await review.open();
  await scrollPageTo(review, 900);
  await stays([1, 2, 3], atTop);
  await page.setViewportSize({ width: 390, height: 844 });
  await scrollPageTo(review, 0);
  const [, down] = atTop[1];
  await expect
    .poll(async () => {
      const [x, y] = await offsetOf(2);
      return x < 100 && y === down;
    })
    .toBe(true);
  const narrow = await measure();
  await scrollPageTo(review, 200);
  await stays([1, 2, 3], narrow);
});

test('a pin rides along with what moves by itself, and with what the page moves', async ({ site, page }) => {
  const { review, pins } = await openPage(site, page, MOVING);
  const { frame } = review;
  await commentOnWord(pins, '#pill', 'Sliding', 'On the sliding label');
  await commentOnWord(pins, '#under', 'sentence', 'On the sentence');

  const pill = frame.locator('#pill');
  const slidTo = (ms) => pill.evaluate((element, time) => element.getAnimations()[0].currentTime >= time, ms);
  const slidingWord = () => pins.wordBox('#pill', 'Sliding');
  for (const ms of [1000, 2000, 3000]) {
    await expect.poll(() => slidTo(ms), { intervals: [50] }).toBe(true);
    const [first, point, last] = [await slidingWord(), await pins.pointOf(1), await slidingWord()];
    const [left, right] = [Math.min(first.x, last.x), Math.max(first.x, last.x) + first.width];
    const gap = Math.max(left - point.x, point.x - right, 0);
    expect(gap, `how far the pin is from its word ${ms} ms into the slide`).toBeLessThan(12);
  }

  const before = await pins.pointOf(2);
  await frame.locator('#announce').click();
  await pins.expectPinIn(2, () => pins.wordBox('#under', 'sentence'));
  const after = await pins.pointOf(2);
  expect(after.y - before.y, 'the pin moved down with its sentence').toBeGreaterThan(100);
});

test('a pin follows a thing that waits before it moves', async ({ site, page }) => {
  const { review, pins } = await openPage(site, page, WAITING);
  const hopper = review.frame.locator('#hopper');
  await commentOnWord(pins, '#hopper', 'Hopping', 'On the hopping label');
  const before = await pins.pointOf(1);

  await review.frame.locator('#jump').click();
  const hasWaited = () => hopper.evaluate((element) => element.getAnimations()[0].currentTime >= 600);
  await expect.poll(hasWaited).toBe(true);
  await hopper.evaluate((element) => {
    const [hop] = element.getAnimations();
    hop.pause();
    hop.currentTime = 3000;
  });

  await pins.expectPinIn(1, () => pins.wordBox('#hopper', 'Hopping'));
  const after = await pins.pointOf(1);
  expect(Math.round(after.x - before.x), 'the pin went half the way with its word').toBe(120);
});

test('going to a hidden comment does not wait for what was moving before', async ({ site, page }) => {
  const { review, pins } = await openPage(site, page, BUSY);
  const { frame } = review;
  await frame.locator('#two-tab').click();
  await commentOnWord(pins, '#tucked', 'second', 'Behind the second tab');
  await review.open();
  await expect(review.pins).toHaveCount(0);
  await frame.locator('#fill').click();
  const isFilling = () => frame.locator('#bar').evaluate((bar) => bar.getAnimations()[0]?.currentTime > 0);
  await expect.poll(isFilling).toBe(true);

  await pins.pickFromList('Behind the second tab');
  await expect.poll(() => review.pin(1).isVisible(), { intervals: [50] }).toBe(true);

  const frames = await frame.locator('body').evaluate(() => globalThis.framesSinceOpened);
  expect(frames, 'frames from opening the tab to the pin showing').toBeLessThan(120);
  await pins.expectPinIn(1, () => pins.wordBox('#tucked', 'second'));
});

test('a pin in a frame leaves when its spot is scrolled out of the frame, and comes back from the list', async ({
  site,
  page,
}) => {
  const { review, pins } = await openPage(site, page, FRAMED);
  const mock = review.frame.frameLocator('#mock');
  const footer = mock.locator('#low');
  const scrollFrameTo = (top) => mock.locator('html').evaluate((_html, y) => globalThis.scrollTo(0, y), top);
  await expect(footer).toHaveText('The footer of the mockup.');
  await footer.scrollIntoViewIfNeeded();
  const box = await footer.boundingBox();
  const saved = await pins.commentAt({ x: box.x + 30, y: box.y + box.height / 2 }, 'On the footer');
  expect(saved.anchor).toMatchObject({ frame: '#mock', selector: '#low' });
  await pins.expectPinIn(1, () => footer.boundingBox());

  await scrollFrameTo(0);
  await expect(review.pins).toHaveCount(0);
  await scrollFrameTo(300);
  await expect(review.pins).toHaveCount(0);

  await pins.pickFromList('On the footer');
  await pins.expectPinIn(1, () => footer.boundingBox());
  await expect(review.pin(1)).toBeInViewport();
  await expect(review.card).not.toContainText(SPOT_HIDDEN);
});
