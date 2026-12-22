import { expect, test } from '../lib/web-fixtures.js';

const MOCKUP = `<!doctype html><title>Email at two widths</title>
<style>body { font: 16px system-ui; margin: 24px; } iframe { border: 1px solid #ccc; display: block; margin: 16px 0; }</style>
<h1>Email at two widths</h1>
<iframe id="wide" width="700" height="200" title="Wide"></iframe>
<iframe id="phone" width="360" height="200" title="Phone"></iframe>
<template id="email"><h2 id="hello">Seven people are waiting on you.</h2><p id="note">Arjun has waited two days for an answer.</p></template>
<script>
  const email = document.getElementById('email').innerHTML;
  for (const id of ['wide', 'phone']) {
    const frame = document.getElementById(id);
    frame.srcdoc = email;
    frame.addEventListener('load', () => { frame.height = frame.contentDocument.documentElement.scrollHeight; });
  }
</script>`;

test('comment on text and elements inside frames of the page', async ({ site, page }) => {
  site.write('mockup.html', MOCKUP);
  const review = await site.open('mockup.html');
  const phone = review.frame.frameLocator('#phone');
  const box = review.card.getByRole('textbox');
  const onHello = async () => {
    const pin = await review.pin(1).boundingBox();
    const text = await phone.locator('#hello').boundingBox();
    expect(Math.abs(pin.y - text.y)).toBeLessThan(50);
    expect(pin.x).toBeGreaterThan(text.x - 10);
    expect(pin.x).toBeLessThan(text.x + text.width + 60);
  };

  await phone.locator('#hello').dblclick({ position: { x: 20, y: 15 } });
  await page.locator('.bubble').click();
  await box.fill('Say who is waiting');
  await box.press('Enter');
  await expect(review.pins).toHaveCount(1);
  const quoted = await review.thread('Say who is waiting');
  expect(quoted.anchor).toMatchObject({ quote: 'Seven', frame: '#phone' });
  await onHello();
  const marked = () => phone.locator('body').evaluate(() => CSS.highlights.get('fusen')?.size);
  await expect.poll(marked).toBe(1);

  await review.open();
  await expect(review.pins).toHaveCount(1);
  await onHello();

  await review.tool('Comment (C)').click();
  await expect(phone.locator('html')).toHaveAttribute('data-fusen-mode', 'comment');
  await phone.locator('#note').click({ position: { x: 20, y: 5 } });
  await box.fill('Make this bold');
  await box.press('Enter');
  await expect(review.pins).toHaveCount(2);
  const pinned = await review.thread('Make this bold');
  expect(pinned.anchor).toMatchObject({ frame: '#phone', selector: '#note' });
  await expect(phone.locator('html')).not.toHaveAttribute('data-fusen-mode');
});

test('a frame of a file next to the page loads, and a comment in it gets a pin', async ({ site }) => {
  site.write('inner.html', '<!doctype html><p id="numbers" style="margin:30px">Rollback numbers for the week.</p>');
  site.write(
    'report.html',
    '<!doctype html><title>Report</title><iframe id="inner" src="inner.html" width="500" height="200"></iframe>',
  );
  const review = await site.open('report.html');
  const numbers = review.frame.frameLocator('#inner').locator('#numbers');
  await expect(numbers).toHaveText('Rollback numbers for the week.');

  await review.tool('Comment (C)').click();
  await expect(review.frame.frameLocator('#inner').locator('html')).toHaveAttribute('data-fusen-mode', 'comment');
  await numbers.click({ position: { x: 20, y: 8 } });
  await review.send('Which week?', 'Comment');

  await expect(review.pins).toHaveCount(1);
  const stored = await review.thread('Which week?');
  expect(stored.anchor).toMatchObject({ frame: '#inner', selector: '#numbers' });
  const pin = await review.pin(1).boundingBox();
  const text = await numbers.boundingBox();
  expect(Math.abs(pin.y - text.y)).toBeLessThan(50);
});
