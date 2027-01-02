// A guest's comment on a part that the owner then removes: both are shown where it stood, once that is published, and both
// have the pin on the part again when it is back. Wifi and Cloudflare links must show it alike.
import { expect } from '@playwright/test';
import { pinsOf } from './pins.js';
import { sharePanel } from './sharing.js';

const BODY = 'Is this still the plan?';
const REMOVED = 'This part was removed or moved';

const pageOf = (middle) => `<!doctype html><title>Latency RCA</title>
<style>body{font:16px/1.6 system-ui;margin:40px}</style>
<h1>Latency RCA</h1>
<p id="first">The p99 latency spiked after the deploy.</p>
${middle}
<p id="end">The end.</p>`;

const section = '<section><p id="part">A second cache is next.</p></section>';

const DAYS = ['Monday', 'Tuesday', 'Wednesday'];
const chart = (days) => `<div id="chart"></div>
<script>
  for (const day of ${JSON.stringify(days)}) {
    const bar = document.createElement('div');
    bar.id = day;
    bar.textContent = day;
    document.querySelector('#chart').append(bar);
  }
</script>`;

// The part the comment is on, the word in it that is selected, and the page with it and without.
export const A_SECTION = { part: '#part', word: 'cache', whole: pageOf(section), without: pageOf('') };
export const A_DRAWN_BAR = {
  part: '#Tuesday',
  word: 'Tuesday',
  whole: pageOf(chart(DAYS)),
  without: pageOf(chart(DAYS.toSpliced(1, 1))),
};

const pinOf = ({ page }) => page.getByRole('button', { name: 'Comment 1', exact: true });

// Where a pin is, from the corner of the page's first paragraph.
async function pinOnPage({ pointOf, boxOf }) {
  const [point, corner] = [await pointOf(1), await boxOf('#first')];
  return { x: point.x - corner.x, y: point.y - corner.y };
}

const expectPinAtThatPlace = (guest, owner) =>
  expect(async () => {
    const [shown, wanted] = [await pinOnPage(guest), await pinOnPage(owner)];
    expect(Math.abs(shown.x - wanted.x), 'across').toBeLessThanOrEqual(2);
    expect(Math.abs(shown.y - wanted.y), 'down').toBeLessThanOrEqual(2);
  }).toPass();

async function publish(page) {
  const { pill } = sharePanel(page);
  await pill.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(pill).toHaveCount(0);
}

const placeOf = async (sandbox, review, id) => {
  const record = await sandbox.api(`/api/pages/${review.pageId}`);
  return record.places[id];
};

async function commentOn(guest, { part, word }) {
  const box = await guest.wordBox(part, word);
  await guest.page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
  await guest.page.getByRole('button', { name: 'Comment', exact: true }).click();
  await guest.post(BODY, 'Ana');
  await expect(guest.pins).toHaveCount(1);
}

// A copy of the part is added right above it: nobody can tell which of the two the comment is about.
export async function expectOneOfTwoAlikeForBoth({ site, page, review, guest }) {
  const owner = { ...review, ...pinsOf(review) };
  await commentOn(guest, A_SECTION);
  await expect(owner.pins).toHaveCount(1);

  site.write('report.html', pageOf(`${section.replace(' id="part"', '')}${section}`));
  await expect(pinOf(owner)).toHaveClass(/unsure/);
  await publish(page);

  await expect(pinOf(guest)).toHaveClass(/unsure/);
  await expectPinAtThatPlace(guest, owner);

  site.write('report.html', A_SECTION.whole);
  await expect(pinOf(owner)).not.toHaveClass(/unsure/);
  await publish(page);
  await expect(pinOf(guest)).not.toHaveClass(/unsure/);
  await expectNormalPins([owner, guest], A_SECTION);
}

async function expectNormalPins(tabs, { part }) {
  for (const tab of tabs) {
    await expect(tab.pins).toHaveCount(1);
    await expect(pinOf(tab)).not.toHaveClass(/removed/);
    await tab.expectPinIn(1, () => tab.boxOf(part), 24);
  }
}

export async function expectRemovedPartPinnedForBoth({ site, sandbox, page, review, guest, thing }) {
  const { part, whole, without } = thing;
  const owner = { ...review, ...pinsOf(review) };
  await commentOn(guest, thing);
  await expect.poll(async () => Boolean(await review.thread(BODY)), 'the owner has it').toBe(true);
  const { id } = await review.thread(BODY);

  site.write('report.html', without);
  await expect(review.frame.locator(part)).toHaveCount(0);
  await expect(pinOf(owner)).toHaveClass(/removed/);
  await expect
    .poll(async () => {
      const place = await placeOf(sandbox, review, id);
      return Boolean(place.stood);
    }, 'where it stood is told')
    .toBe(true);

  await publish(page);

  await expect(guest.content.locator(part)).toHaveCount(0);
  await expect(pinOf(guest)).toHaveClass(/removed/);
  await expectPinAtThatPlace(guest, owner);
  await guest.openThread(1);
  await expect(guest.card).toContainText(REMOVED);
  await guest.close();

  site.write('report.html', whole);
  await expect(review.frame.locator(part)).toHaveCount(1);
  await publish(page);

  await expect(guest.content.locator(part)).toHaveCount(1);
  await expectNormalPins([owner, guest], thing);
}
