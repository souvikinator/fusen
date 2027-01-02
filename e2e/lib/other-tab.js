// A page whose script draws one of two tabs at a time, and an owner who edits and publishes it from the first tab, so
// that their own fusen never sees what the comment is on in the new version. Wifi and Cloudflare links must show it alike.
import { expect } from '@playwright/test';
import { sharePanel } from './sharing.js';

const BODY = 'Which region is this?';

const pageSaying = (title) => `<!doctype html><title>Orders</title>
<style>body{font:16px/1.6 system-ui;margin:40px}</style>
<h1>${title}</h1>
<button id="summary">Summary</button> <button id="details">Details</button>
<div id="shown"></div>
<script>
  const TABS = { summary: ['All is well'], details: ['North 120', 'South 340', 'West 95'] };
  const show = (name) => {
    const rows = TABS[name].map((words, row) => {
      const element = document.createElement('p');
      element.id = name + row;
      element.textContent = words;
      return element;
    });
    document.querySelector('#shown').replaceChildren(...rows);
  };
  for (const name of Object.keys(TABS)) {
    document.getElementById(name).addEventListener('click', () => show(name));
  }
  show('summary');
</script>`;

export const TWO_TABS = pageSaying('Orders');

async function expectPinOnDetails(guest) {
  await expect(guest.content.locator('h1')).toHaveText('Orders, revised');
  await guest.content.locator('#details').click();
  await guest.expectPinIn(1, () => guest.boxOf('#details1'));
}

export async function expectPinOnTabTheOwnerDidNotOpen({ site, page, review, invite }) {
  const guest = await invite();
  await guest.content.locator('#details').click();
  await guest.comment(BODY, { on: '#details1', name: 'Ana' });
  await expect.poll(() => review.thread(BODY)).toBeTruthy();

  site.write('report.html', pageSaying('Orders, revised'));
  await expect(review.frame.locator('h1')).toHaveText('Orders, revised');
  const { pill } = sharePanel(page);
  await pill.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(pill).toHaveCount(0);

  await expectPinOnDetails(guest);
  await expectPinOnDetails(await invite());
  await review.frame.locator('#details').click();
  await expect(review.pins, 'the owner has it there too').toHaveCount(1);
}
