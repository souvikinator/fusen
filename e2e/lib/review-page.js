// What you do on a fusen page, by clicking, and what fusen's own record says happened.
import { expect } from '@playwright/test';

export function reviewPage({ page, sandbox, pageId }) {
  const threads = async () => {
    const record = await sandbox.api(`/api/pages/${pageId}`);
    return record.threads;
  };
  const thread = async (body) => {
    const all = await threads();
    return all.find((found) => found.body === body);
  };
  const card = page.locator('.pop');
  const frame = page.frameLocator('#fusen-page');
  // The toolbar's agent status; toasts are status messages too.
  const status = page.getByRole('status', { name: /^(Agent|fusen)/ });

  // An agent that ended its turn and now waits for comments. The turn ends only once the page shows working, which
  // proves fusen has the turn the listener started.
  const listenTo = async (agent) => {
    const turn = agent.startTurn();
    await expect(status).toHaveAccessibleName(/^Agent is working/);
    await agent.endTurn();
    return turn;
  };

  const open = async () => {
    const url = `http://fusen.localhost:${sandbox.env.FUSEN_PORT}/p/${pageId}/`;
    await page.goto(url);
    await expect(page.getByRole('button', { name: 'Comment (C)' })).toBeVisible();
  };

  // Writes in the open composer and sends it as `mode`: Comment, Ask agent or Ask agent privately. The menu is
  // opened only to change the mode, as you would.
  const send = async (body, mode) => {
    const button = card.locator('.ract button').first();
    const label = mode === 'Ask agent privately' ? 'Ask privately' : mode;
    const shown = await button.textContent();
    if (shown.trim() !== label) {
      await card.getByRole('button', { name: 'Who sees it' }).click();
      await page.getByRole('menuitemradio', { name: new RegExp(`^${mode}(?! privately)`) }).click();
    }
    await card.locator('textarea').fill(body);
    await button.click();
  };

  // A click on the page's own content in comment mode opens the composer there.
  const leave = async (body, { on = '#first', mode = 'Ask agent' } = {}) => {
    const close = card.getByRole('button', { name: 'Close' });
    if (await close.isVisible()) {
      await close.click();
    }
    await page.getByRole('button', { name: 'Comment (C)' }).click();
    await frame.locator(on).click();
    await send(body, mode);
    await expect.poll(async () => Boolean(await thread(body))).toBe(true);
  };

  // Selects the whole of an element's text with the mouse and comments on that selection.
  const leaveOnText = async (body, on) => {
    await page.frameLocator('iframe').locator(on).click({ clickCount: 3 });
    await page.getByRole('button', { name: 'Comment', exact: true }).click();
    await send(body, 'Ask agent');
    await expect.poll(async () => Boolean(await thread(body))).toBe(true);
  };

  const showThread = async (number) => {
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: `Comment ${number}`, exact: true }).click();
    await expect(card.locator('.tnum')).toHaveText(`#${number}`);
  };

  const followUp = async (number, body, mode = 'Ask agent') => {
    await showThread(number);
    await send(body, mode);
  };

  const answers = async (body) => {
    const found = await thread(body);
    return (found?.replies ?? []).map((reply) => reply.body);
  };

  return {
    pageId,
    open,
    leave,
    leaveOnText,
    showThread,
    followUp,
    answers,
    thread,
    threads,
    card,
    status,
    frame,
    listenTo,
  };
}
