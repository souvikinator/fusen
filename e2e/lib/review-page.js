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
  // The page under review, inside fusen's own page around it.
  const frame = page.frameLocator('#fusen-page');
  const tool = (name) => page.getByRole('button', { name, exact: true });
  const pin = (number) => tool(`Comment ${number}`);
  const pins = page.getByRole('button', { name: /^Comment \d+$/ });
  // The toolbar's agent status; toasts are status messages too.
  const status = page.getByRole('status', { name: /^(Agent|fusen)/ });

  // A reply, or a comment on the page as a whole, that a test needs to be there already: no clicks, the same request
  // the page makes. A comment on a part of the page is made with leave: only a click remembers where the part is.
  const post = async (fields) => {
    const url = `http://127.0.0.1:${sandbox.env.FUSEN_PORT}/api/pages/${pageId}/comments`;
    const headers = { 'content-type': 'application/json', 'x-fusen': '1' };
    const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(fields) });
    expect(response.ok, `posting ${fields.body}`).toBe(true);
    const { comment } = await response.json();
    return comment;
  };

  // An agent that ended its turn and now waits for comments. The page has shown it working by then.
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

  // A click on the page's own content in comment mode opens the composer there: in the middle of `on`, or `at` a share
  // of its box. Gives fusen's record of the comment.
  const leave = async (body, { on = '#first', at = { x: 0.5, y: 0.5 }, mode = 'Ask agent' } = {}) => {
    const close = card.getByRole('button', { name: 'Close' });
    if (await close.isVisible()) {
      await close.click();
    }
    await tool('Comment (C)').click();
    // The page learns of comment mode by message: a click before that is an ordinary click.
    await expect(frame.locator('html')).toHaveAttribute('data-fusen-mode', 'comment');
    const box = await frame.locator(on).boundingBox();
    await frame.locator(on).click({ position: { x: box.width * at.x, y: box.height * at.y } });
    await send(body, mode);
    await expect.poll(async () => Boolean(await thread(body))).toBe(true);
    return thread(body);
  };

  // A comment that arrives while this tab is busy with something else: made in another tab, as someone else's is.
  const leaveElsewhere = async (body, spot) => {
    const tab = await page.context().newPage();
    const elsewhere = reviewPage({ page: tab, sandbox, pageId });
    await elsewhere.open();
    await elsewhere.leave(body, { ...spot, mode: 'Comment' });
    await tab.close();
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
    await pin(number).click();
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

  // Where the page under review is scrolled to: nothing on screen says it.
  const scrolledTo = () => frame.locator('body').evaluate(() => globalThis.scrollY);

  return {
    page,
    pageId,
    open,
    leave,
    leaveElsewhere,
    leaveOnText,
    send,
    showThread,
    followUp,
    post,
    listenTo,
    scrolledTo,
    answers,
    thread,
    threads,
    card,
    status,
    frame,
    tool,
    pin,
    pins,
  };
}
