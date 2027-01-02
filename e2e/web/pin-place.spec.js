import { isIn, middleOf, pinsOf } from '../lib/pins.js';
import { expect, test } from '../lib/web-fixtures.js';

const WIDE = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 800 };

const REPORT = `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><title>Orders</title>
<style>
  body { margin: 24px; font: 16px/1.6 system-ui; }
  main { max-width: 900px; }
  p { margin: 0 0 24px; }
  #cards { display: flex; flex-wrap: wrap; gap: 40px; margin-bottom: 40px; }
  .card { flex: 1 1 240px; padding: 28px; border: 1px solid #999; border-radius: 12px; }
  #chips { display: flex; gap: 32px; }
  .chip { padding: 4px 12px; background: #ddd; border-radius: 99px; }
</style>
<main>
  <p id="intro">Orders from the northern region rose for seven weeks in a row, while returns stayed flat across every warehouse that we track.</p>
  <p id="next">Returns are the open question for the spring review.</p>
  <div id="cards">
    <div class="card" id="north"><b>North</b><br>1,204 orders</div>
    <div class="card" id="south"><b>South</b><br>962 orders</div>
    <div class="card" id="east"><b>East</b><br>731 orders</div>
  </div>
  <div id="chips"><span style="display: contents"><span class="chip">Fast</span><span class="chip">Cheap</span></span><span class="chip">Good</span></div>
</main>`;

const bar = (day, orders, at) =>
  `<rect x="${40 + at * 100}" y="${200 - orders * 2}" width="60" height="${orders * 2}" fill="#789"><title>${day}: ${orders} orders</title></rect>`;

const PICTURES = `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><title>Pictures</title>
<style>
  body { margin: 24px; font: 16px/1.6 system-ui; }
  img, svg { display: block; width: 100%; max-width: 560px; height: auto; margin-bottom: 32px; }
  #mock { width: 400px; height: 240px; padding: 20px; box-sizing: border-box; border: 1px solid #999; transform-origin: 0 0; }
  #mock.small { transform: scale(0.6); }
</style>
<img id="map" alt="Map of the routes" width="560" height="280"
  src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 560 280'%3E%3Crect width='560' height='280' fill='%23cde'/%3E%3C/svg%3E">
<svg id="chart" viewBox="0 0 560 220" role="img" aria-label="Orders by day">
  ${bar('Mon', 40, 0)}${bar('Tue', 85, 1)}${bar('Wed', 52, 2)}${bar('Thu', 66, 3)}${bar('Fri', 30, 4)}
</svg>
<button id="sort">Sort</button> <button id="shrink">Shrink</button>
<div id="mock"><b>Checkout</b><br>Pay with card</div>
<script>
  document.getElementById('sort').addEventListener('click', () => {
    const chart = document.getElementById('chart');
    const bars = [...chart.querySelectorAll('rect')].sort((a, b) => b.height.baseVal.value - a.height.baseVal.value);
    for (const [at, each] of bars.entries()) {
      each.setAttribute('x', 40 + at * 100);
      chart.append(each);
    }
  });
  document.getElementById('shrink').addEventListener('click', () => document.getElementById('mock').classList.add('small'));
</script>`;

async function openPage(site, page, html) {
  await page.setViewportSize(WIDE);
  site.write('page.html', html);
  const review = await site.open('page.html');
  return { review, pins: pinsOf(review) };
}

test('a click on a word keeps its pin on that word at every width and after a reload', async ({ site, page }) => {
  const { review, pins } = await openPage(site, page, REPORT);
  const seven = () => pins.wordBox('#intro', 'seven');
  const clicked = middleOf(await seven());

  const saved = await pins.commentAt(clicked, 'On seven');

  expect(saved.anchor).toMatchObject({
    selector: '#intro',
    tag: 'p',
    near: { piece: { quote: 'seven' }, across: { of: 'piece', by: 0 }, down: { of: 'piece', by: 0 } },
  });
  await pins.expectPinAt(1, () => clicked);
  await page.setViewportSize(PHONE);
  await pins.expectPinIn(1, seven, 1);
  await review.open();
  await pins.expectPinIn(1, seven, 1);
  await page.setViewportSize(WIDE);
  await pins.expectPinAt(1, () => clicked);
});

test('a click in the empty space of a box stays in that space at every width', async ({ site, page }) => {
  const { review, pins } = await openPage(site, page, REPORT);
  const [north, intro, fast] = [
    await pins.boxOf('#north'),
    await pins.boxOf('#intro'),
    await pins.boxOf('.chip:first-child'),
  ];
  const inCorner = { x: north.x + 9, y: north.y + 9 };
  const besideCard = { x: north.x + north.width + 12, y: north.y + north.height / 2 };
  const underIntro = { x: intro.x + 200, y: intro.y + intro.height + 8 };
  const besideChip = { x: fast.x + fast.width + 10, y: fast.y + fast.height / 2 };
  const inMargin = { x: 10, y: intro.y + 10 };

  const corner = await pins.commentAt(inCorner, 'Corner of a card');
  const gap = await pins.commentAt(besideCard, 'Between two cards');
  const under = await pins.commentAt(underIntro, 'Under the first paragraph');
  const chip = await pins.commentAt(besideChip, 'Beside a chip');
  const margin = await pins.commentAt(inMargin, 'In the margin of the page');

  const expectAbout = (measure, wanted) => {
    expect(measure).toMatchObject({ of: wanted.of, at: wanted.at });
    expect(Math.abs(measure.by - wanted.by), `${wanted.by} pixels from the ${wanted.of}`).toBeLessThanOrEqual(1);
  };
  expect(corner.anchor).toMatchObject({ selector: '#north', near: { piece: { quote: 'North' } } });
  expectAbout(corner.anchor.near.across, { of: 'box', at: 0, by: 8 });
  expectAbout(corner.anchor.near.down, { of: 'box', at: 0, by: 8 });
  expect(gap.anchor).toMatchObject({ selector: '#cards' });
  expectAbout(gap.anchor.near.across, { of: 'block', at: 1, by: 12 });
  expect(under.anchor).toMatchObject({ tag: 'main' });
  expectAbout(under.anchor.near.down, { of: 'block', at: 1, by: 8 });
  expect(chip.anchor).toMatchObject({ selector: '#chips', near: { piece: { quote: 'Fast' } } });
  expectAbout(chip.anchor.near.across, { of: 'block', at: 1, by: 10 });
  expect(margin.anchor).toMatchObject({ selector: ':root', tag: 'html' });
  expectAbout(margin.anchor.near.across, { of: 'box', at: 0, by: 10 });
  for (const [at, clicked] of [inCorner, besideCard, underIntro, besideChip, inMargin].entries()) {
    await pins.expectPinAt(at + 1, () => clicked);
  }

  const expectInTheSameSpaces = async () => {
    await pins.expectPinAt(1, async () => {
      const card = await pins.boxOf('#north');
      return { x: card.x + 9, y: card.y + 9 };
    });
    await pins.expectPinIn(2, () => pins.boxOf('#cards'));
    await expect(async () => {
      const [point, above, below] = [await pins.pointOf(3), await pins.boxOf('#intro'), await pins.boxOf('#next')];
      expect(point.y, 'under the first paragraph').toBeGreaterThan(above.y + above.height);
      expect(point.y, 'above the second').toBeLessThan(below.y);
    }).toPass();
    await pins.expectPinAt(4, async () => {
      const first = await pins.boxOf('.chip:first-child');
      return { x: first.x + first.width + 10, y: first.y + first.height / 2 };
    });
    await expect(async () => {
      const point = await pins.pointOf(5);
      expect(Math.abs(point.x - 10), 'as far into the margin').toBeLessThanOrEqual(2);
    }).toPass();
  };
  await page.setViewportSize(PHONE);
  await expectInTheSameSpaces();
  for (const number of [1, 2, 3, 4, 5]) {
    const point = await pins.pointOf(number);
    expect(isIn(point, { x: 0, y: 0, ...PHONE }) || point.y > PHONE.height, `pin ${number} is on the page`).toBe(true);
  }
  await review.open();
  await expectInTheSameSpaces();
});

// What a browser extension or a tool puts into a page: there, and drawn nowhere.
const HELPER = 'position:absolute;left:-9999px;top:0;width:0;height:0;visibility:hidden';

function addHelper(body, look) {
  const helper = body.ownerDocument.createElement('div');
  helper.id = 'helper';
  helper.style.cssText = look;
  body.append(helper);
}

const dropHelper = (body) => body.querySelector('#helper').remove();

const WITH_A_SCRIPT = `${REPORT}<script>document.title = 'Orders this week';</script>`;

for (const [kind, html] of [
  ['without scripts', REPORT],
  ['with a script', WITH_A_SCRIPT],
]) {
  test(`a pin in the margin of a page ${kind} stays there when something not the page’s comes and goes`, async ({
    site,
    page,
  }) => {
    const { review, pins } = await openPage(site, page, html);
    const body = review.frame.locator('body');
    const intro = await pins.boxOf('#intro');
    const [before, during] = [
      { x: 10, y: intro.y + 10 },
      { x: 14, y: intro.y + 40 },
    ];

    await pins.commentAt(before, 'Before the helper came');
    await body.evaluate(addHelper, HELPER);
    await pins.commentAt(during, 'While the helper was there');
    await pins.expectPinAt(1, () => before);
    await pins.expectPinAt(2, () => during);

    await body.evaluate(dropHelper);
    await review.open();
    await pins.expectPinAt(1, () => before);
    await pins.expectPinAt(2, () => during);
  });
}

test('a click on a picture or a shape keeps its place on it', async ({ site, page }) => {
  const { review, pins } = await openPage(site, page, PICTURES);
  const shareOf = async (number, selector) => {
    const [point, box] = [await pins.pointOf(number), await pins.boxOf(selector)];
    return { x: (point.x - box.x) / box.width, y: (point.y - box.y) / box.height };
  };
  const expectShare = (number, selector, wanted) =>
    expect(async () => {
      const share = await shareOf(number, selector);
      expect(Math.abs(share.x - wanted.x), `pin ${number} across ${selector}`).toBeLessThan(0.012);
      expect(Math.abs(share.y - wanted.y), `pin ${number} down ${selector}`).toBeLessThan(0.02);
    }).toPass();
  const [map, chart, mock] = [await pins.boxOf('#map'), await pins.boxOf('#chart'), await pins.boxOf('#mock')];
  const thursday = review.frame.locator('#chart rect', { has: page.locator('title', { hasText: 'Thu' }) });

  const onMap = await pins.commentAt({ x: map.x + map.width * 0.8, y: map.y + map.height * 0.27 }, 'On the map');
  const onBar = await pins.commentAt(middleOf(await thursday.boundingBox()), 'On Thursday');
  const betweenBars = { x: chart.x + chart.width * (120 / 560), y: chart.y + chart.height * (60 / 220) };
  const onChart = await pins.commentAt(betweenBars, 'Between two bars');
  const inMock = await pins.commentAt(
    { x: mock.x + mock.width * 0.8, y: mock.y + mock.height * 0.62 },
    'In the mockup',
  );

  expect(onMap.anchor).toMatchObject({ selector: '#map', tag: 'img' });
  expect(onMap.anchor.near).toBeUndefined();
  expect(onBar.anchor).toMatchObject({ text: 'Thu: 66 orders', tag: 'rect' });
  expect(onChart.anchor).toMatchObject({ selector: '#chart', tag: 'svg' });
  expect(onChart.anchor.near, 'a bar has no words to be found by').toBeUndefined();
  expect(inMock.anchor).toMatchObject({ selector: '#mock', near: { piece: { quote: 'card' } } });
  const expectInTheSamePlaces = async () => {
    await expectShare(1, '#map', { x: 0.8, y: 0.27 });
    await pins.expectPinIn(2, () => thursday.boundingBox());
    await expectShare(3, '#chart', { x: 120 / 560, y: 60 / 220 });
    await expectShare(4, '#mock', { x: 0.8, y: 0.62 });
  };
  await expectInTheSamePlaces();
  await page.setViewportSize(PHONE);
  await expectInTheSamePlaces();

  await review.frame.locator('#shrink').click();
  await expectShare(4, '#mock', { x: 0.8, y: 0.62 });
  await review.frame.locator('#sort').click();
  await pins.expectPinIn(2, () => thursday.boundingBox());
  await review.open();
  await pins.expectPinIn(2, () => thursday.boundingBox());
  await expectShare(1, '#map', { x: 0.8, y: 0.27 });
});
