// What people do when a page is shared: the owner in the Share panel, everyone else through the link.
import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

// A link's token lets anyone in, so it stays out of test reports: a step's title would name the address.
export async function visit(page, link) {
  await page.evaluate((address) => globalThis.location.assign(address), link);
  await expect(page.getByRole('button', { name: 'Comment (C)' })).toBeVisible();
}

export const redacted = (link) => link.replace(/\/s\/[^/?]+/, '/s/…');

export function sharePanel(page) {
  const tool = page.getByRole('button', { name: /^Share(d$| ·|$)/ });
  const panel = page.getByRole('dialog', { name: 'Share' });
  const place = (name) => panel.getByRole('switch', { name, exact: true });
  // A place's whole row: its switch, what it says about itself and what is under it.
  const row = (name) => panel.locator('.place').filter({ has: page.getByRole('switch', { name, exact: true }) });
  const confirm = panel.locator('.confirm');
  const version = panel.locator('.sf .ver b');
  const note = panel.locator('.sf .ver small');
  const link = panel.getByRole('textbox', { name: 'Link' });
  const pill = page.locator('.pill').filter({ hasText: 'not published' });

  const open = async () => {
    await tool.click();
    await expect(panel.getByRole('switch', { name: 'Same wifi' })).toBeVisible();
  };
  const close = async () => {
    await panel.getByRole('button', { name: 'Close' }).click();
    await expect(panel).toBeHidden();
  };
  // Turns a place on the way a person does, and gives the link it shows.
  const turnOn = async (name) => {
    await place(name).click();
    await confirm.getByRole('button', { name: 'Turn on' }).click();
    await expect(place(name)).toBeChecked();
    await expect(link).toHaveValue(/\/s\//);
    return link.inputValue();
  };
  const turnOff = async (name) => {
    await place(name).click();
    await confirm.getByRole('button', { name: 'Turn off' }).click();
    await expect(place(name)).not.toBeChecked();
    await expect(link).toBeHidden();
  };

  return { tool, panel, place, row, confirm, version, note, link, pill, open, close, turnOn, turnOff };
}

// Learn more leads to `section` of fusen's website. A build without a website has no such link.
export async function expectLearnMore(row, section) {
  const website = await row.page().locator('script[data-fusen-page]').getAttribute('data-fusen-site');
  const links = await row
    .getByRole('link', { name: 'Learn more' })
    .evaluateAll((found) => found.map(({ href }) => href));
  expect(links).toEqual(website ? [new URL(section, website).href] : []);
}

// Same wifi needs an address on a local network, which a machine may not have.
export async function needsWifi(sandbox, pageId) {
  const { targets } = await sandbox.api(`/api/pages/${pageId}/sharing`);
  const wifi = targets.find((target) => target.name === 'wifi');
  test.skip(!wifi.ready, 'this machine has no address on a local network');
}

// Someone who isn't the owner, on a shared page.
export function collaborator(page) {
  const card = page.locator('.pop, .sheet');
  const rows = card.locator('.msg');
  const bodies = card.locator('.msg .body');
  const pins = page.getByRole('button', { name: /^Comment \d+$/ });
  const content = page.frameLocator('iframe');

  const compose = async (on) => {
    await page.getByRole('button', { name: 'Comment (C)' }).click();
    await expect(content.locator('html')).toHaveAttribute('data-fusen-mode', 'comment');
    await content.locator(on).click();
    await expect(card.getByRole('textbox', { name: 'Comment' })).toBeVisible();
  };
  // Writes in the open composer and posts it. The first comment asks for a name; later ones don't.
  const post = async (body, name) => {
    const before = await pins.count();
    if (name) {
      await card.getByRole('textbox', { name: 'Your name' }).fill(name);
    }
    await card.getByRole('textbox', { name: 'Comment' }).fill(body);
    await card.getByRole('button', { name: 'Comment', exact: true }).click();
    await expect(pins).toHaveCount(before + 1);
  };
  const comment = async (body, { on = '#first', name } = {}) => {
    await compose(on);
    await post(body, name);
  };
  const openThread = async (number) => {
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: `Comment ${number}`, exact: true }).click();
    await expect(card.locator('.tnum')).toHaveText(`#${number}`);
  };
  const reply = async (body) => {
    await card.getByRole('textbox', { name: 'Reply' }).fill(body);
    await card.getByRole('button', { name: 'Reply', exact: true }).click();
    await expect(bodies.filter({ hasText: body })).toBeVisible();
  };
  const close = () => card.getByRole('button', { name: 'Close' }).click();
  // Deleting by mouse, on a computer: the trash on the row, then the button that confirms.
  const askDelete = (row) => rows.nth(row).getByRole('button', { name: 'Delete message' }).click();

  return { page, card, rows, bodies, pins, content, compose, post, comment, openThread, reply, close, askDelete };
}

// What fusen hands this person's browser about the page's comments, shown or not.
export const givenTo = (page) =>
  page.evaluate(async () => {
    const { fusenApi } = globalThis.document.querySelector('script[data-fusen-page]').dataset;
    const response = await fetch(fusenApi);
    return response.text();
  });

// Tries the owner's Ask again with what a guest's browser has, and says how each try was answered.
export const askAgainAsGuest = (page, pageId, commentId) =>
  page.evaluate(
    async ([id, comment]) => {
      const { fusenApi } = globalThis.document.querySelector('script[data-fusen-page]').dataset;
      const ask = async (api) => {
        const headers = { 'content-type': 'application/json', 'x-fusen': '1' };
        const response = await fetch(`${api}/comments/${comment}/ask-again`, { method: 'POST', headers, body: '{}' });
        return response.status;
      };
      return [await ask(fusenApi), await ask(`/api/pages/${id}`)];
    },
    [pageId, commentId],
  );

// Who else the toolbar says is here.
export function presence(page) {
  const faces = page.getByRole('button', { name: /here: you/ });
  const list = page.getByRole('dialog', { name: "Who's here" });
  const expectPeople = async (names, places) => {
    await faces.click();
    await expect(list.locator('.prow b')).toHaveText(names);
    await expect(list.locator('.prow small')).toHaveText(places);
    await faces.click();
    await expect(list).toBeHidden();
  };
  return { faces, expectPeople };
}

// The requests a tab makes for the HTML of a state of the page's source, from now on.
export function sourcesAskedBy(tab) {
  const asked = [];
  tab.on('request', (request) => {
    if (request.url().includes('/sources/')) {
      asked.push(new URL(request.url()).pathname);
    }
  });
  return asked;
}

// For a state no click leads to, such as a link made long ago or elsewhere: changes fusen's own record of a page.
// Only while fusen is stopped, or it writes over the change.
export function editRecord(sandbox, pageId, change) {
  const file = path.join(sandbox.env.FUSEN_HOME, 'pages', pageId, 'page.json');
  const record = JSON.parse(fs.readFileSync(file, 'utf8'));
  change(record);
  fs.writeFileSync(file, JSON.stringify(record));
}
