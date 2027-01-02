// A collaborator's comment that names a button of the page as what has to be clicked to see its part. Their browser can
// send any it likes, so the owner's must not click it.
import { expect } from '@playwright/test';

const OWN = 'Check this one';
const THEIRS = 'What is behind this?';
const HIDDEN = 'Its spot isn’t on the page now';

export const A_PAGE_WITH_A_BUTTON = `<!doctype html><title>Orders</title>
<style>body{font:16px/1.6 system-ui;margin:40px}</style>
<h1>Orders</h1>
<button id="details">Details</button>
<button id="send">Send to everyone</button>
<p id="hidden" hidden>South 340</p>
<script>
  const pressed = [];
  for (const button of document.querySelectorAll('button')) {
    button.addEventListener('click', () => {
      pressed.push(button.id);
      document.body.dataset.pressed = pressed.join(' ');
    });
  }
  document.querySelector('#details').addEventListener('click', () => { document.querySelector('#hidden').hidden = false; });
</script>`;

const naming = (button) => (route) => {
  const sent = route.request().postDataJSON();
  return route.continue({ postData: { ...sent, anchor: { ...sent.anchor, opens: [button] } } });
};

// The owner's own comment is picked last: its button is pressed, and by then a press for the other would be over.
export async function expectOnlyOwnPresses({ review, pins, guest }) {
  await review.frame.locator('#details').click();
  await review.leave(OWN, { on: '#hidden', mode: 'Comment' });
  await guest.page.route('**/api/comments', naming('#send'));
  await guest.content.locator('#details').click();
  await guest.comment(THEIRS, { on: '#hidden', name: 'Ana' });
  await expect.poll(() => review.thread(THEIRS)).toBeTruthy();
  const { anchor } = await review.thread(THEIRS);
  expect(anchor.opens).toEqual(['#send']);

  await review.open();
  await pins.pickFromList(THEIRS);
  await expect(review.card).toContainText(HIDDEN);
  await pins.pickFromList(OWN);
  await expect(review.pins).toHaveCount(2);
  await expect(review.frame.locator('body')).toHaveAttribute('data-pressed', 'details');
}
