import { expect, test } from '../lib/web-fixtures.js';

const PAGE = `<!doctype html><title>Latency RCA</title><p id="first">Latency went up.</p>`;

function report(site) {
  site.write('report.html', PAGE);
  return site.open('report.html', { title: 'Latency RCA' });
}

test('the toolbar and its ⋯ menu, with the mouse', async ({ site, page }) => {
  const review = await report(site);
  const bar = page.locator('.toolbar');
  const more = review.tool('More');
  const menu = page.getByRole('menu', { name: 'More' });
  const share = page.getByRole('dialog', { name: 'Share' });

  await expect(bar).toMatchAriaSnapshot(`
    - button "Move the bar (arrow keys, Home to reset)"
    - button "Pages (P)"
    - button "Comment (C)"
    - button "Comments"
    - button "Share"
    - button "More"
    - status "Agent isn’t connected"
  `);
  // The tools are icons with tooltips; the page's name sits next to the grip and opens Pages.
  await expect(bar.locator('button.tool')).toHaveText(['', '']);
  await expect(more).toHaveAttribute('data-tip', 'More');
  await expect(bar.locator('.grip + .pagename')).toHaveText('Latency RCA');
  await expect(review.tool('Pages (P)')).toHaveAttribute('aria-haspopup', 'dialog');
  await expect(more).toHaveAttribute('aria-haspopup', 'menu');

  await more.click();
  await expect(more).toHaveAttribute('aria-expanded', 'true');
  await expect(more, 'a mouse click leaves focus on ⋯').toBeFocused();
  await expect(menu.getByRole('menuitem').nth(0)).toHaveText('Dark page');
  await expect(menu.getByRole('menuitem').nth(1)).toHaveText('Hide toolbar');
  await expect(menu.locator('a, button:not([role=menuitem])')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);

  await more.click();
  await review.tool('Share').click();
  await expect(menu).toHaveCount(0);
  await expect(share).toBeVisible();
  await more.click();
  await expect(share).toHaveCount(0);

  await menu.getByRole('menuitem', { name: 'Hide toolbar' }).click();
  await expect(menu).toHaveCount(0);
  await expect(review.tool('Comment (C)')).toHaveCount(0);
  await expect(review.status).toBeVisible();
  await expect(page.getByRole('button', { name: /^Move the bar/ })).toBeVisible();
  await review.tool('Show the toolbar').click();
  await expect(review.tool('Comment (C)')).toBeVisible();
  await expect(more).toBeVisible();
});

test('the ⋯ menu with the keyboard', async ({ site, page }) => {
  const review = await report(site);
  const more = review.tool('More');
  const menu = page.getByRole('menu', { name: 'More' });
  const rows = menu.getByRole('menuitem');
  const theme = menu.getByRole('menuitem', { name: 'Dark page' });
  const hide = menu.getByRole('menuitem', { name: 'Hide toolbar' });
  const press = (key) => page.keyboard.press(key);

  await more.focus();
  await press('ArrowDown');
  await expect(theme).toBeFocused();
  await press('ArrowDown');
  await expect(hide).toBeFocused();
  await press('ArrowUp');
  await press('ArrowUp');
  await expect(rows.last(), 'the arrows wrap around').toBeFocused();
  await press('Home');
  await expect(theme).toBeFocused();
  await press('End');
  await expect(rows.last()).toBeFocused();
  await press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(more).toBeFocused();

  await press('Enter');
  await expect(theme).toBeFocused();
  await press('ArrowDown');
  await press('Enter');
  const unfold = review.tool('Show the toolbar');
  await expect(unfold).toBeFocused();
  await press('Enter');
  await expect(more).toBeFocused();
});

test('turn the page dark and light again', async ({ site, page }) => {
  const review = await report(site);
  const pick = async (name) => {
    await review.tool('More').click();
    await page.getByRole('menuitem', { name }).click();
    await expect(page.getByRole('menu')).toHaveCount(0);
  };
  const frame = page.locator('#fusen-page');
  const html = review.frame.locator('html');

  await pick('Dark page');
  await expect(page.locator('.ui')).toHaveAttribute('data-theme', 'dark');
  await expect(frame).toHaveCSS('filter', /invert/);
  await expect(html).toHaveAttribute('data-fusen-invert', '');

  await pick('Light page');
  await expect(frame).toHaveCSS('filter', 'none');
  await expect(page.locator('.ui')).toHaveAttribute('data-theme', 'light');
});

test('move the toolbar, by keys and by dragging, and put it back', async ({ site, page }) => {
  const review = await report(site);
  const bar = page.locator('.toolbar');
  const grip = page.getByRole('button', { name: /^Move the bar/ });
  const place = async () => {
    const { x, y } = await bar.boundingBox();
    return { x, y };
  };
  const home = await place();

  await grip.focus();
  for (let nudge = 0; nudge < 30; nudge += 1) {
    await grip.press('ArrowUp');
  }
  await expect
    .poll(async () => {
      const { y } = await place();
      return y;
    })
    .toBeLessThan(100);
  const raised = await place();
  await page.getByRole('button', { name: /^Comments/ }).click();
  const list = await page.getByRole('dialog', { name: 'Comments' }).boundingBox();
  const top = await bar.boundingBox();
  expect(list.y, 'pop-ups open below a toolbar at the top').toBeGreaterThanOrEqual(top.y + top.height);
  await page.getByRole('button', { name: /^Comments/ }).click();

  const handle = await grip.boundingBox();
  const from = { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 400, from.y + 500, { steps: 3 });
  await page.mouse.up();
  const dropped = await place();
  expect(Math.abs(dropped.x - raised.x - 400)).toBeLessThan(30);
  expect(Math.abs(dropped.y - raised.y - 500)).toBeLessThan(30);

  await review.open();
  const after = await place();
  expect(Math.abs(after.x - dropped.x)).toBeLessThan(2);
  expect(Math.abs(after.y - dropped.y)).toBeLessThan(2);
  await grip.press('Home');
  await expect.poll(place).toEqual(home);
});

test('the Comments list gives way to comment mode, and in comment mode Escape closes only the list', async ({
  site,
  page,
}) => {
  const review = await report(site);
  const comment = review.tool('Comment (C)');
  const comments = page.getByRole('button', { name: /^Comments/ });
  const list = page.getByRole('dialog', { name: 'Comments' });

  await comments.click();
  await expect(list).toBeVisible();
  await comment.click();
  await expect(list).toHaveCount(0);
  await expect(comment).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await expect(comment).toHaveAttribute('aria-pressed', 'false');

  await comments.click();
  await expect(list).toBeVisible();
  await page.keyboard.press('c');
  await expect(list).toHaveCount(0);
  await expect(comment).toHaveAttribute('aria-pressed', 'true');

  await comments.click();
  await expect(list).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(list).toHaveCount(0);
  await expect(comment).toHaveAttribute('aria-pressed', 'true');
  await expect(review.frame.locator('html')).toHaveAttribute('data-fusen-mode', 'comment');
});
