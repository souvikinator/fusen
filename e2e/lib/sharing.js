// What people do when a page is shared: the owner in the Share panel, everyone else through the link.
import { expect, test } from '@playwright/test';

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

  return { tool, panel, place, confirm, version, note, link, pill, open, close, turnOn, turnOff };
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
