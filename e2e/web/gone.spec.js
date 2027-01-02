// What happens to a comment's pin when the part of the page it is on is rewritten, moved or removed.
import { expect, test } from '../lib/web-fixtures.js';

// Sections without ids, as agents write them: a comment's place is then only its position among the others.
const section = (heading, ...paragraphs) =>
  `<section class="s"><h2>${heading}</h2>${paragraphs.map((text) => `<p>${text}</p>`).join('\n')}</section>`;
const COST = section('Cost', 'Four thousand requests a day.', 'About two hundred dollars.');
const WATCH = section('What to watch', 'Deploy the schema first.', 'Then the clients.');
const SCHEMA = section('Schema', 'One new column.', 'Two old ones go away.');
const NEXT = section('Next steps', 'Ask the data team.', 'Pick a date.');

const pageOf = (...sections) => `<!doctype html><title>Rollout</title>
<style>body { font: 16px/1.6 system-ui; margin: 40px; } .s { padding: 12px 0; }</style>
<main><h1>Rollout plan</h1>${sections.join('\n')}</main>`;

const GONE = 'Can’t find this part on the page anymore';
const REMOVED = 'This part was removed or moved';
const CHANGED = 'This part changed since the comment';

async function openPage(site, ...sections) {
  site.write('plan.html', pageOf(...sections));
  const review = await site.open('plan.html');
  const on = (text) => review.frame.getByText(text, { exact: true });
  // Comments on the text by selecting it, or on the element by clicking it.
  const select = async (text) => {
    await on(text).click({ clickCount: 3 });
    await review.page.getByRole('button', { name: 'Comment', exact: true }).click();
    await review.send(`Selected ${text}`, 'Comment');
    await expect(review.card).toHaveCount(0);
  };
  const click = async (text) => {
    await review.tool('Comment (C)').click();
    await expect(review.frame.locator('html')).toHaveAttribute('data-fusen-mode', 'comment');
    await on(text).click();
    await review.send(`Clicked ${text}`, 'Comment');
    await expect(review.card).toHaveCount(0);
  };
  const edit = (...next) => site.write('plan.html', pageOf(...next));
  // Neither can be measured while the page reloads. `toPass` looks again then.
  const expectPinOn = (number, text) =>
    expect(async () => {
      const pin = await review.pin(number).boundingBox();
      const spot = await on(text).boundingBox();
      expect(Math.abs(pin.y + pin.height - (spot.y + spot.height / 2)), `pin ${number} is on “${text}”`).toBeLessThan(
        24,
      );
    }).toPass();
  const list = review.page.getByRole('dialog', { name: 'Comments' });
  const openList = () => review.page.getByRole('button', { name: /^Comments, \d+ open/ }).click();
  return { ...review, on, select, click, edit, expectPinOn, list, openList };
}

test('removing a section leaves its pins where it was, marked as removed, and the list says so', async ({
  site,
  page,
}) => {
  const review = await openPage(site, COST, WATCH, SCHEMA, NEXT);
  await review.select('What to watch');
  await review.click('Deploy the schema first.');
  await review.click('Four thousand requests a day.');
  await review.click('One new column.');
  await review.select('Ask the data team.');
  await expect(review.pins).toHaveText(['1', '2', '3', '4', '5']);

  review.edit(COST, SCHEMA, NEXT);

  await expect(review.on('What to watch')).toHaveCount(0);
  await expect(review.pins).toHaveText(['1', '2', '3', '4', '5']);
  await expect(review.pin(1)).toHaveClass(/removed/);
  await expect(review.pin(2)).toHaveClass(/removed/);
  await expect(review.pin(3)).not.toHaveClass(/removed/);
  await review.expectPinOn(3, 'Four thousand requests a day.');
  await review.expectPinOn(4, 'One new column.');
  await review.expectPinOn(5, 'Ask the data team.');
  await review.openList();
  const rows = review.list.getByRole('button', { name: REMOVED });
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText('Selected What to watch');
  await expect(rows.nth(1)).toContainText('Clicked Deploy the schema first.');

  // Its thread still opens, says the same, and can be resolved.
  await rows.nth(0).click();
  await expect(review.card).toContainText(REMOVED);
  await review.card.getByRole('button', { name: 'Resolve' }).click();
  await review.openList();
  await expect(review.list.getByRole('button', { name: REMOVED })).toHaveCount(1);
  await page.keyboard.press('Escape');

  // A section that comes back gets its pin back.
  review.edit(COST, WATCH, SCHEMA, NEXT);
  await expect(review.pins).toHaveText(['2', '3', '4', '5']);
  await expect(review.pin(2)).not.toHaveClass(/removed/);
  await review.expectPinOn(2, 'Deploy the schema first.');
});

test('a pin stays on its spot when the words there are rewritten', async ({ site }) => {
  const review = await openPage(site, COST, WATCH, SCHEMA, NEXT);
  await review.select('What to watch');
  await review.click('Two old ones go away.');
  await review.select('Four thousand requests a day.');

  const watch = section('Three risks', 'Deploy the schema first.', 'Then the clients.');
  const schema = section('Schema', 'One new column.', 'The two phone columns are dropped a week later.');
  const cost = section('Cost', 'It serves 4,000 requests every day.', 'About two hundred dollars.');
  review.edit(cost, watch, schema, NEXT);

  await expect(review.on('Three risks')).toBeVisible();
  await review.expectPinOn(1, 'Three risks');
  await review.expectPinOn(2, 'The two phone columns are dropped a week later.');
  await review.expectPinOn(3, 'It serves 4,000 requests every day.');

  // Rewritten again, in edits that also remove the section between the two and then add one before them.
  review.edit(cost, section('Schema', 'One new column.', 'The phone columns go last.'), NEXT);
  await expect(review.on('The phone columns go last.')).toBeVisible();
  await expect(review.pins).toHaveText(['1', '2', '3']);
  await expect(review.pin(1)).toHaveClass(/removed/);
  await review.expectPinOn(2, 'The phone columns go last.');
  await review.expectPinOn(3, 'It serves 4,000 requests every day.');

  // As many sections as at first again: the removed one's pin doesn't come back on another.
  review.edit(section('Why', 'Sign-up needs a phone.'), COST, schema, NEXT);
  await expect(review.on('Sign-up needs a phone.')).toBeVisible();
  await expect(review.pins).toHaveText(['1', '2', '3']);
  await expect(review.pin(1)).toHaveClass(/removed/);
  await review.expectPinOn(2, 'The two phone columns are dropped a week later.');
  await review.expectPinOn(3, 'Four thousand requests a day.');
});

test('the pin of a section that is moved stays where it stood, and comes back with the section', async ({ site }) => {
  const review = await openPage(site, COST, WATCH, SCHEMA, NEXT);
  await review.select('Four thousand requests a day.');
  await review.click('One new column.');

  review.edit(SCHEMA, COST, WATCH, NEXT);

  await expect(review.frame.locator('h2').first()).toHaveText('Schema');
  await expect(review.pin(2)).toHaveClass(/removed/);
  await expect(async () => {
    const { y, height } = await review.pin(2).boundingBox();
    const above = await review.on('Then the clients.').boundingBox();
    const below = await review.on('Next steps').boundingBox();
    expect(y + height).toBeGreaterThanOrEqual(above.y + above.height);
    expect(y + height).toBeLessThanOrEqual(below.y);
  }).toPass();
  await expect(review.pin(1)).not.toHaveClass(/removed|changed/);
  await review.expectPinOn(1, 'Four thousand requests a day.');
  await review.openList();
  await expect(review.list.getByRole('button', { name: REMOVED })).toHaveCount(1);
  await review.page.keyboard.press('Escape');

  review.edit(COST, WATCH, SCHEMA, NEXT);

  await expect(review.pin(2)).not.toHaveClass(/removed/);
  await review.expectPinOn(2, 'One new column.');
});

// A list that a script draws from its data, in the order it was last asked for.
const DRAWN = `<section class="s"><h2>Sizes</h2><button type="button" id="turn">Largest first</button><ul id="sizes"></ul>
<script>
  const sizes = ['Alpha is small', 'Mid is medium', 'Zeta is large'];
  const list = document.getElementById('sizes');
  const draw = (lines) => list.replaceChildren(...lines.map((line) => Object.assign(document.createElement('li'), { textContent: line })));
  draw(sizes);
  document.getElementById('turn').addEventListener('click', () => draw(sizes.toReversed()));
</script></section>`;

test('a line that a script draws keeps its pin after an edit, in whatever order the script draws it', async ({
  site,
}) => {
  const review = await openPage(site, DRAWN, NEXT);
  await review.on('Largest first').click();
  await expect(review.frame.locator('li').first()).toHaveText('Zeta is large');
  await review.click('Zeta is large');

  review.edit(DRAWN, section('Next steps', 'Ask the data team.', 'Pick another date.'));

  await expect(review.on('Pick another date.')).toBeVisible();
  await expect(review.frame.locator('li').first()).toHaveText('Alpha is small');
  await review.expectPinOn(1, 'Zeta is large');
  await expect(review.pin(1)).not.toHaveClass(/removed|changed/);
});

const rotaDue = (end) =>
  `${'Every night the rota covers the northern yard and the coast team. '.repeat(3)}Due in ${end}.`;

test('a paragraph that is reworded far into it says that it changed, and an edit elsewhere says nothing', async ({
  site,
}) => {
  const review = await openPage(site, section('Rota', rotaDue('May')), NEXT);
  await review.click(rotaDue('May'));

  review.edit(section('Rota', rotaDue('May')), section('Next steps', 'Ask the data team.', 'Pick another date.'));
  await expect(review.on('Pick another date.')).toBeVisible();
  await expect(review.pin(1)).not.toHaveClass(/changed/);

  review.edit(section('Rota', rotaDue('June')), NEXT);
  await expect(review.pin(1)).toHaveClass(/changed/);
  await review.openList();
  await expect(review.list.getByRole('button', { name: CHANGED })).toHaveCount(1);
});

test('a comment whose saved place only holds other parts loses its pin with its text', async ({ site }) => {
  const review = await openPage(site, COST, SCHEMA);
  // As fusen saved a triple click before: the place is what holds both this block and the next.
  await review.post({ body: 'Drop this', anchor: { quote: 'What to watch\n\n', selector: 'main' } });

  await review.openList();
  await expect(review.list.getByRole('button', { name: GONE })).toHaveCount(1);
  await expect(review.pins).toHaveCount(0);
});

test('a comment on one common word is marked as removed with its paragraph, though the word is elsewhere', async ({
  site,
  page,
}) => {
  const slow = section('Risks', 'Second, the rollback is slow.');
  const cache = section('Results', 'First place went to the queue.', 'Second place went to the cache.');
  const review = await openPage(site, COST, slow, cache);
  await review.on('Second, the rollback is slow.').dblclick({ position: { x: 12, y: 12 } });
  await page.getByRole('button', { name: 'Comment', exact: true }).click();
  await review.send('Which second?', 'Comment');
  await expect(review.card).toHaveCount(0);
  const saved = await review.thread('Which second?');
  expect(saved.anchor.quote).toBe('Second');
  await review.expectPinOn(1, 'Second, the rollback is slow.');

  review.edit(COST, cache);

  await expect(review.on('Second, the rollback is slow.')).toHaveCount(0);
  await expect(review.pins).toHaveText(['1']);
  await expect(review.pin(1)).toHaveClass(/removed/);
  await review.openList();
  await expect(review.list.getByRole('button', { name: REMOVED })).toHaveCount(1);
  await page.keyboard.press('Escape');

  // Its paragraph comes back in another place: the pin stays where it was until the paragraph is there again.
  review.edit(COST, cache, slow);
  await expect(review.on('Second, the rollback is slow.')).toBeVisible();
  await expect(review.pin(1)).toHaveClass(/removed/);
  review.edit(COST, slow, cache);
  await expect(review.pin(1)).not.toHaveClass(/removed/);
  await review.expectPinOn(1, 'Second, the rollback is slow.');
});

test('pins of a replaced section stand apart down the new one, in the order they stood', async ({ site }) => {
  const plan = section(
    'Plan',
    'Copy the rows overnight.',
    'Check the row counts.',
    'Switch the readers over.',
    'Watch errors for a day.',
    'Delete the old table.',
  );
  const review = await openPage(site, COST, plan, NEXT);
  await review.click('Copy the rows overnight.');
  await review.click('Delete the old table.');

  const rewrite = section(
    'Another way',
    'Write to both stores for a week, comparing every answer before anything moves.',
    'Turn reads on for one team first, and widen only while nobody complains.',
    'Keep a switch that sends everyone back within a minute.',
    'Remove the double writing after a quiet month.',
  );
  review.edit(COST, rewrite, NEXT);

  await expect(review.pin(1)).toHaveClass(/removed/);
  await expect(review.pin(2)).toHaveClass(/removed/);
  const foot = async (number) => {
    const { y, height } = await review.pin(number).boundingBox();
    return y + height;
  };
  await expect(async () => {
    const above = await review.on('About two hundred dollars.').boundingBox();
    const below = await review.on('Next steps').boundingBox();
    const top = above.y + above.height;
    const shareDown = async (number) => ((await foot(number)) - top) / (below.y - top);
    const early = await shareDown(1);
    const late = await shareDown(2);
    expect(early, 'the early one is in the upper part').toBeLessThan(0.25);
    expect(late, 'the late one is in the lower part').toBeGreaterThan(0.75);
  }).toPass();
});
