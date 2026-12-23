import { expect, test } from '../lib/web-fixtures.js';

const TABS = `<!doctype html><title>Two tabs</title>
<style>body { font: 16px system-ui; margin: 40px; } [hidden] { display: none; }</style>
<p id="always">Above the tabs.</p>
<button id="one-tab">First</button><button id="two-tab">Second</button>
<section id="one"><p>The first tab is open.</p></section>
<section id="two" hidden><p id="tucked">Only on the second tab.</p></section>
<details id="open" open><summary>Open at first</summary><p>Text in the open section.</p></details>
<details><summary>Closed at first</summary><p id="shut">Text in the closed section.</p></details>
<script>
  const show = (open) => {
    document.getElementById('one').hidden = open !== 'one';
    document.getElementById('two').hidden = open !== 'two';
  };
  document.getElementById('one-tab').addEventListener('click', () => show('one'));
  document.getElementById('two-tab').addEventListener('click', () => show('two'));
</script>`;

// Each way a page can hide content that HTML or ARIA can name, plus a panel that names nothing.
const KINDS = `<!doctype html><title>Hidden kinds</title>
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

test('pins on hidden text stay away until the tab or section opens', async ({ site, page }) => {
  site.write('tabs.html', TABS);
  const review = await site.open('tabs.html');
  await review.post({ body: 'Here', anchor: { quote: 'Above the tabs' } });
  await review.post({ body: 'Tab', anchor: { quote: 'Only on the second tab' } });
  await review.post({ body: 'Open', anchor: { quote: 'Text in the open section' } });
  await review.post({ body: 'Shut', anchor: { quote: 'Text in the closed section' } });
  await review.post({ body: 'Shut element', anchor: { selector: '#shut', x: 0.5, y: 0.5 } });
  const onText = async (number, id) => {
    const pin = await review.pin(number).boundingBox();
    const text = await review.frame.locator(id).boundingBox();
    expect(Math.abs(pin.y - text.y), `pin ${number} is on its text`).toBeLessThan(50);
  };
  await expect(review.pins).toHaveText(['1', '3']);
  // Hidden is not gone: the list has nothing to say about it.
  await page.getByRole('button', { name: /^Comments, 5 open/ }).click();
  const list = page.getByRole('dialog', { name: 'Comments' });
  await expect(list.getByRole('button', { name: 'Shut element' })).toBeVisible();
  await expect(list).not.toContainText('Can’t find this part');
  await page.keyboard.press('Escape');

  await review.frame.getByText('Open at first').click();
  await expect(review.pins).toHaveText(['1']);
  await review.frame.getByRole('button', { name: 'Second' }).click();
  await expect(review.pins).toHaveText(['1', '2']);
  await onText(2, '#tucked');
  await review.frame.getByRole('button', { name: 'First' }).click();
  await expect(review.pins).toHaveText(['1']);
  await review.frame.getByText('Closed at first').click();
  await expect(review.pins).toHaveText(['1', '4', '5']);
  await onText(4, '#shut');
  await onText(5, '#shut');
});

test('picking a comment from the list shows its hidden target', async ({ site, page }) => {
  site.write('kinds.html', KINDS);
  const review = await site.open('kinds.html');
  const targets = {
    'by-controls': 'Named by aria-controls',
    nested: 'Inside a closed section',
    'by-label': 'Named by aria-labelledby',
    'until-found': 'Hidden until found',
    nameless: 'Nothing names this panel',
  };
  for (const [id, quote] of Object.entries(targets)) {
    await review.post({ body: `About ${id}`, anchor: { quote } });
  }
  const pick = async (id) => {
    await review.open();
    await page.getByRole('button', { name: /^Comments, 5 open/ }).click();
    await page
      .getByRole('dialog', { name: 'Comments' })
      .getByRole('button', { name: `About ${id}` })
      .click();
  };

  for (const [at, id] of ['by-controls', 'nested', 'by-label', 'until-found'].entries()) {
    await pick(id);
    await expect(review.frame.locator(`#${id}`), targets[id]).toBeVisible();
    await expect(review.card.locator('.tnum')).toHaveText(`#${at + 1}`);
    await expect(review.pin(at + 1)).toBeVisible();
  }
  await expect(review.frame.locator('body')).toHaveAttribute('data-matched', 'yes');

  // Nothing says how to show a panel nothing names, so it stays hidden and its thread opens without a pin.
  await pick('nameless');
  await expect(review.card).toContainText('Its spot isn’t on the page now');
  await expect(review.frame.locator('#nameless')).toBeHidden();
});

test('a comment on a tab that names no panel opens that tab again from the list', async ({ site, page }) => {
  site.write('tabs.html', TABS);
  const review = await site.open('tabs.html');
  const tucked = review.frame.locator('#tucked');
  await review.frame.getByRole('button', { name: 'Second' }).click();
  await review.tool('Comment (C)').click();
  await expect(review.frame.locator('html')).toHaveAttribute('data-fusen-mode', 'comment');
  await tucked.click();
  await review.card.getByRole('textbox', { name: 'Comment' }).fill('Behind the second tab');
  await review.card.getByRole('button', { name: 'Comment', exact: true }).click();
  await expect(review.pins).toHaveCount(1);

  await review.open();
  await expect(tucked).toBeHidden();
  await expect(review.pins).toHaveCount(0);
  await page.getByRole('button', { name: /^Comments, 1 open/ }).click();
  await page.getByRole('dialog', { name: 'Comments' }).getByRole('button', { name: 'Behind the second tab' }).click();

  await expect(tucked).toBeVisible();
  await expect(review.pin(1)).toBeVisible();
  await expect(review.card).toContainText('Behind the second tab');
  await expect(review.card).not.toContainText('Its spot isn’t on the page now');
});
