// Deleting messages and threads: the owner can delete anything, a guest only what they wrote.
import { reportPage } from '../lib/page-text.js';
import { expect, PHONE, test } from '../lib/share-fixtures.js';
import { collaborator, needsWifi, sharePanel, visit } from '../lib/sharing.js';

const NOTHING = 'rgba(0, 0, 0, 0)';

function openReport(site) {
  site.write('report.html', reportPage());
  return site.open('report.html');
}

// A thread that a guest called Ana starts on the wifi link, the agent answers, and Ana goes on with.
async function talkWithAna({ site, sandbox, page, agent, join }) {
  const review = await openReport(site);
  await needsWifi(sandbox, review.pageId);
  const share = sharePanel(page);
  await share.open();
  const link = await share.turnOn('Same wifi');
  await share.close();
  const guest = collaborator(await join());
  await visit(guest.page, link);
  await guest.comment('From a guest', { name: 'Ana' });
  await expect.poll(async () => Boolean(await review.thread('From a guest'))).toBe(true);
  const { id } = await review.thread('From a guest');
  await agent.reply(id, 'Noted, thanks Ana');
  await guest.openThread(1);
  await guest.reply('Ana again');
  await guest.reply('Ana once more');
  await review.showThread(1);
  const owner = collaborator(page);
  await expect(owner.rows).toHaveCount(4);
  return { review, guest, owner };
}

const trash = (row) => row.getByRole('button', { name: 'Delete message' });

function confirmOf(card) {
  const box = card.locator('.rowconfirm');
  const text = box.locator('> span').first();
  const button = (name) => box.getByRole('button', { name, exact: true });
  return { box, text, button };
}

async function askAndLeaveUnanswered({ review, agent }, body) {
  const turn = await review.listenTo(agent);
  await review.followUp(1, body);
  expect(await turn.handedOver).toContain(body);
  // The turn that got the ask ends without a reply.
  await review.listenTo(agent);
  await expect(review.card).toContainText('No answer');
}

// Left and right edges, and top and bottom.
async function edges(locator) {
  const box = await locator.boundingBox();
  return { left: box.x, right: box.x + box.width, top: box.y, bottom: box.y + box.height };
}

async function expectOnEdgesOf(lower, row) {
  const [under, above] = await Promise.all([edges(lower), edges(row)]);
  expect(under.left).toBeCloseTo(above.left, 0);
  expect(under.right).toBeCloseTo(above.right, 0);
  expect(under.top).toBeCloseTo(above.bottom, 0);
}

test('a guest deletes only what they wrote, and a message others answered stays as deleted', async ({
  site,
  sandbox,
  page,
  agent,
  join,
}) => {
  const { review, guest } = await talkWithAna({ site, sandbox, page, agent, join });
  await review.leave('Only the owner may see this', { on: '#second', mode: 'Ask agent privately' });
  for (const [row, count] of [1, 0, 1, 1].entries()) {
    await expect(trash(guest.rows.nth(row))).toHaveCount(count);
  }

  // Past the buttons, straight at the server, the guest is refused too.
  const thread = await review.thread('From a guest');
  const answer = thread.replies.find((reply) => reply.body === 'Noted, thanks Ana');
  const secret = await review.thread('Only the owner may see this');
  const refusal = (commentId) =>
    guest.page.evaluate(async (id) => {
      const { fusenApi } = globalThis.document.querySelector('script[data-fusen-page]').dataset;
      const response = await fetch(`${fusenApi}/comments/${id}`, { method: 'DELETE', headers: { 'x-fusen': '1' } });
      return response.status;
    }, commentId);
  expect(await refusal(answer.id)).toBe(403);
  expect(await refusal(secret.id)).toBe(404);
  const kept = await review.threads();
  expect(kept.map((found) => found.body)).toContain('Only the owner may see this');
  expect(kept.flatMap((found) => found.replies.map((reply) => reply.id))).toContain(answer.id);

  await guest.askDelete(0);
  const confirm = confirmOf(guest.card);
  await expect(confirm.text).toHaveText('Others replied, so it shows as “Message deleted”.');
  await expect(confirm.button('Cancel')).toBeFocused();
  await expect(guest.card.locator('.msg.doomed')).toHaveCount(1);
  await confirm.button('Delete').click();

  const first = guest.rows.nth(0);
  await expect(first.locator('.body')).toHaveText('Message deleted');
  await expect(first.locator('.who .meta')).toBeVisible();
  await expect(trash(first)).toHaveCount(0);
  await expect(guest.rows).toHaveCount(4);
  await expect
    .poll(async () => {
      const found = await review.thread('');
      return found && [found.id, found.withdrawn];
    })
    .toEqual([thread.id, true]);
});

test('the owner has a trash on every message, shown on hover and on keyboard focus', async ({
  site,
  sandbox,
  page,
  agent,
  join,
}) => {
  const { owner } = await talkWithAna({ site, sandbox, page, agent, join });
  for (const row of [0, 1, 2, 3]) {
    await expect(trash(owner.rows.nth(row))).toHaveCount(1);
  }
  await expect(owner.card.locator('.thead').getByRole('button', { name: /Delete/ })).toHaveCount(0);

  await owner.rows.nth(2).hover();
  for (const [row, opacity] of ['0', '0', '1', '0'].entries()) {
    await expect(trash(owner.rows.nth(row))).toHaveCSS('opacity', opacity);
  }
  await expect(owner.rows.nth(2)).not.toHaveCSS('background-color', NOTHING);

  await page.mouse.move(4, 4);
  await expect(trash(owner.rows.nth(2))).toHaveCSS('opacity', '0');
  await trash(owner.rows.nth(1)).focus();
  await expect(trash(owner.rows.nth(1))).toHaveCSS('opacity', '1');
});

test('deleting a question takes the agent’s answer with it, and the confirm says so', async ({ site, page, agent }) => {
  const review = await openReport(site);
  await review.leave('Where does it hurt?', { mode: 'Comment' });
  await askAndLeaveUnanswered({ review, agent }, 'Which commit broke it?');
  const owner = collaborator(page);
  const confirm = confirmOf(owner.card);

  // An ask whose turn ended has no answer to drop, and the confirm says nothing about one.
  await owner.askDelete(1);
  await expect(confirm.text).toHaveText('Delete this message?');
  await expect(confirm.button('Cancel')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(confirm.box).toHaveCount(0);
  await expect(owner.card.locator('.msg.doomed')).toHaveCount(0);
  await expect(owner.card).toBeVisible();

  const { replies } = await review.thread('Where does it hurt?');
  await agent.reply(replies[0].id, 'Commit 4f2a broke it.');
  await expect(owner.rows).toHaveCount(3);
  await owner.askDelete(1);

  await expect(confirm.text).toHaveText('This deletes the question and the agent’s answer.');
  await expect(confirm.button('Delete both')).toBeVisible();
  const marked = owner.card.locator('.msg.doomed');
  await expect(marked).toHaveCount(2);
  // The confirm sits right under the last marked message, its text in the message column, all of it one red.
  await expectOnEdgesOf(confirm.box, owner.rows.nth(2));
  const [words, message] = await Promise.all([edges(confirm.text), edges(owner.rows.nth(2).locator('.body'))]);
  expect(words.left).toBeCloseTo(message.left, 0);
  const red = await confirm.box.evaluate((box) => globalThis.getComputedStyle(box).backgroundColor);
  expect(red).not.toBe(NOTHING);
  await expect(marked.nth(0)).toHaveCSS('background-color', red);
  await expect(marked.nth(1)).toHaveCSS('background-color', red);

  // Another trash moves the one confirm there.
  await owner.askDelete(0);
  await expect(confirm.text).toHaveText('This deletes the whole thread.');
  await expect(confirm.box).toHaveCount(1);
  await expect(marked).toHaveCount(3);
  await confirm.button('Cancel').click();
  await expect(confirm.box).toHaveCount(0);
  await expect(marked).toHaveCount(0);
});

test('a delete is sent once, shows that it is going, and says why when the server refuses', async ({
  site,
  page,
  agent,
}) => {
  const review = await openReport(site);
  await review.leave('Keep me', { mode: 'Comment' });
  const { id } = await review.thread('Keep me');
  await agent.reply(id, 'First');
  await agent.reply(id, 'Second');
  await review.showThread(1);
  const owner = collaborator(page);
  const confirm = confirmOf(owner.card);
  const held = [];
  await page.route('**/comments/*', (route) => {
    held.push(route);
  });

  await owner.askDelete(2);
  await confirm.button('Delete').dblclick();

  await expect(confirm.button('Deleting…')).toBeDisabled();
  await expect(confirm.button('Cancel')).toBeDisabled();
  await expect.poll(() => held.length).toBe(1);
  await held[0].continue();
  await expect(owner.rows).toHaveCount(2);
  await expect(confirm.box).toHaveCount(0);
  expect(held).toHaveLength(1);

  await page.unroute('**/comments/*');
  await page.route('**/comments/*', (route) => route.fulfill({ status: 500, json: { error: 'The server said no.' } }));
  await owner.askDelete(1);
  await confirm.button('Delete').click();

  await expect(page.locator('.toast')).toContainText('The server said no.');
  await expect(confirm.button('Delete')).toBeEnabled();
  await expect(owner.rows).toHaveCount(2);
});

test('an open confirm closes by itself when its message goes', async ({ site, sandbox, page, agent, join }) => {
  const { guest, owner } = await talkWithAna({ site, sandbox, page, agent, join });
  await owner.askDelete(3);
  await expect(confirmOf(owner.card).box).toBeVisible();

  await guest.askDelete(3);
  await confirmOf(guest.card).button('Delete').click();

  await expect(owner.rows).toHaveCount(3);
  await expect(confirmOf(owner.card).box).toHaveCount(0);
  await expect(owner.card).toBeVisible();
});

test('the first message’s trash deletes the whole thread', async ({ site, page }) => {
  const review = await openReport(site);
  await review.leave('A thread to keep', { mode: 'Comment' });
  await review.leave('A thread to delete', { on: '#second', mode: 'Comment' });
  await review.showThread(2);
  const owner = collaborator(page);
  const confirm = confirmOf(owner.card);

  await owner.askDelete(0);
  await expect(confirm.text).toHaveText('This deletes the whole thread.');
  await confirm.button('Delete thread').click();

  await expect(owner.card).toHaveCount(0);
  await expect(owner.pins).toHaveCount(1);
  await expect(page.locator('.toast')).toContainText('Thread deleted');
  await expect.poll(async () => Boolean(await review.thread('A thread to delete'))).toBe(false);
});

test('a page without comments shows newcomers a hint, once', async ({ site, page }) => {
  const review = await openReport(site);
  const toast = page.locator('.toast');
  await expect(toast).toContainText('Press C or pick Comment');
  await review.leave('The only thread', { mode: 'Comment' });
  await review.showThread(1);
  const owner = collaborator(page);

  await owner.askDelete(0);
  await confirmOf(owner.card).button('Delete thread').click();

  await expect(toast).toHaveText('Thread deleted');
  await expect(toast).toHaveCount(0);
  await expect(owner.pins).toHaveCount(0);
});

test('a page that has comments when it opens never shows the hint for newcomers', async ({ site, page }) => {
  const review = await openReport(site);
  await review.leave('Already here', { mode: 'Comment' });
  const hint = page.getByText('Press C or pick Comment');
  await review.open();
  await review.showThread(1);
  await expect(hint).toHaveCount(0);
  const owner = collaborator(page);

  await owner.askDelete(0);
  await confirmOf(owner.card).button('Delete thread').click();

  await expect(page.locator('.toast')).toHaveText('Thread deleted');
  await expect(page.locator('.toast')).toHaveCount(0);
  await expect(hint).toHaveCount(0);
});

test('private messages sit in their own lane, and a delete is confirmed inside it', async ({ site, page, agent }) => {
  const review = await openReport(site);
  await review.leave('For everyone', { mode: 'Comment' });
  await review.followUp(1, 'Is it only this page?', 'Ask agent privately');
  await expect.poll(() => review.answers('For everyone')).toHaveLength(1);
  const { replies } = await review.thread('For everyone');
  await agent.reply(replies[0].id, 'Only this one.');
  const owner = collaborator(page);
  const lane = owner.card.locator('.lane');
  const outside = owner.card.locator('.msgs > .msg');
  const inside = lane.locator('.msg');
  await expect(inside).toHaveCount(2);

  // The lane is as wide as a row, its pictures and text line up with the rows outside, and nothing overlaps.
  const [row, box] = await Promise.all([edges(outside), edges(lane)]);
  expect(box.left).toBeCloseTo(row.left, 0);
  expect(box.right).toBeCloseTo(row.right, 0);
  expect(box.top).toBeGreaterThanOrEqual(row.bottom - 0.5);
  for (const part of ['.av', '.body']) {
    const [out, within] = await Promise.all([edges(outside.locator(part)), edges(inside.first().locator(part))]);
    expect(within.left, part).toBeCloseTo(out.left, 0);
  }
  await expect(lane).toHaveCSS('border-top-style', 'dashed');
  await expect(lane).toHaveCSS('background-color', NOTHING);
  await expect(inside.nth(1)).toHaveCSS('border-top-width', '0px');

  await trash(inside.nth(1)).click();
  await expectOnEdgesOf(confirmOf(lane).box, inside.nth(1));
});

// The owner's page, opened again at a phone's size, once it has what the test needs.
async function onPhone(join, sandbox, review) {
  const phone = await join(PHONE);
  await phone.goto(`http://fusen.localhost:${sandbox.env.FUSEN_PORT}/p/${review.pageId}/`);
  await phone.getByRole('button', { name: 'Comment 1', exact: true }).tap();
  const sheet = phone.locator('.sheet');
  return { phone, sheet, rows: sheet.locator('.msg'), remove: sheet.getByRole('button', { name: 'Delete' }) };
}

test.describe('on a phone', () => {
  test('tapping a message offers Delete under it', async ({ site, sandbox, join }) => {
    const review = await openReport(site);
    await review.leave('Delete me on the phone', { mode: 'Comment' });
    const { phone, sheet, rows, remove } = await onPhone(join, sandbox, review);
    const row = rows.first();
    const rowact = sheet.locator('.rowact');
    await expect(sheet.getByRole('button', { name: /^Delete/ })).toHaveCount(0);

    await row.locator('.who').tap();
    const [body, button, whole] = await Promise.all([edges(row.locator('.body')), edges(rowact), edges(row)]);
    expect(button.left).toBeCloseTo(body.left, 0);
    expect(button.top).toBeGreaterThanOrEqual(body.bottom);
    expect(button.bottom).toBeLessThanOrEqual(whole.bottom);
    expect(button.bottom - button.top).toBeGreaterThanOrEqual(32);
    await expect(row).not.toHaveCSS('background-color', NOTHING);
    await row.locator('.who').tap();
    await expect(rowact).toHaveCount(0);
    await row.locator('.who').tap();
    await expect(rowact).toBeVisible();
    await sheet.locator('.tnum').tap();
    await expect(rowact).toHaveCount(0);

    await row.locator('.who').tap();
    await remove.tap();
    const confirm = confirmOf(sheet);
    await expect(confirm.text).toHaveText('This deletes the whole thread.');
    await expect(confirm.button('Cancel')).toBeFocused();
    await expectOnEdgesOf(confirm.box, row);
    const [words, message] = await Promise.all([edges(confirm.text), edges(row.locator('.body'))]);
    expect(words.left).toBeCloseTo(message.left, 0);
    await confirm.button('Delete thread').tap();

    await expect(sheet).toHaveCount(0);
    await expect(phone.getByRole('button', { name: /^Comment \d+$/ })).toHaveCount(0);
    await expect(phone.locator('.toast')).toHaveText('Thread deleted');
  });

  test('a question with answers asks before all of them go, and Escape keeps them', async ({
    site,
    sandbox,
    agent,
    join,
  }) => {
    const review = await openReport(site);
    await review.leave('About the p99', { mode: 'Comment' });
    await review.followUp(1, 'Is p95 worth adding?');
    await expect.poll(() => review.answers('About the p99')).toHaveLength(1);
    const { replies } = await review.thread('About the p99');
    await agent.reply(replies[0].id, 'Yes.');
    await agent.reply(replies[0].id, 'And p50.');
    const { phone, sheet, rows, remove } = await onPhone(join, sandbox, review);
    await expect(rows).toHaveCount(4);

    await rows.nth(1).locator('.who').tap();
    await remove.tap();
    const confirm = confirmOf(sheet);
    await expect(confirm.text).toHaveText('This deletes the question and the agent’s answers.');
    await expect(confirm.button('Delete')).toBeVisible();
    await expect(confirm.button('Cancel')).toBeFocused();
    await phone.keyboard.press('Escape');

    await expect(confirm.box).toHaveCount(0);
    await expect(sheet).toBeVisible();
    await expect(rows).toHaveCount(4);
  });
});
