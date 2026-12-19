import fs from 'node:fs';
import path from 'node:path';
import { pageLink, waitFor } from './e2e-lib.mjs';

const TABS = `<!doctype html><title>Two tabs</title>
<style>body { font: 16px system-ui; margin: 40px; } [hidden] { display: none; }</style>
<h1>Two tabs</h1>
<button id="first">First</button><button id="second">Second</button>
<section id="one"><p>The first tab is open.</p></section>
<section id="two" hidden><p id="tucked">Only on the second tab.</p></section>
<script>
  const show = (open) => {
    document.getElementById('one').hidden = open !== 'one';
    document.getElementById('two').hidden = open !== 'two';
  };
  document.getElementById('first').addEventListener('click', () => show('one'));
  document.getElementById('second').addEventListener('click', () => show('two'));
</script>`;

// A closed <details> hides its content with content-visibility: hidden, which keeps the boxes: unlike
// display: none, getClientRects still finds them.
const COLLAPSIBLES = `<!doctype html><title>Collapsibles</title>
<style>body { font: 16px system-ui; margin: 40px; }</style>
<h1>Collapsibles</h1>
<details id="open" open><summary>Open at first</summary><p id="inside">Text in the open section.</p></details>
<details id="shut"><summary>Closed at first</summary><p id="hidden-note">Text in the closed section.</p></details>
<p id="after">A paragraph after both sections.</p>`;

async function addComment(port, pageId, anchor) {
  await fetch(`http://127.0.0.1:${port}/api/pages/${pageId}/comments`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-fusen': '1' },
    body: JSON.stringify({ body: 'Is this right?', anchor }),
  });
}

function openPage({ fusen, project, port }, file, html, title) {
  fs.writeFileSync(path.join(project, file), html);
  const url = fusen('open', file, '--session', 'e2e', '--title', title).match(pageLink(port))[0];
  return { url, pageId: url.match(/p_[0-9a-f]+/)[0] };
}

const pinCount = (shell) => shell(`return qa('button.pin').length`);

// Each way a page can hide content that HTML or ARIA can name, plus tabs that name nothing.
const HIDDEN_KINDS = `<!doctype html><title>Hidden kinds</title>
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
<button onclick="document.getElementById('loose').hidden = false">Show the loose panel</button>
<div id="loose" hidden><p>Nothing names this panel.</p></div>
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

async function revealFromList(setup) {
  const { tab, check, port } = setup;
  const { shell, inPage, navigate } = tab;
  const { url, pageId } = openPage(setup, 'hidden-kinds.html', HIDDEN_KINDS, 'Hidden kinds');
  const targets = [
    ['by-controls', 'Named by aria-controls'],
    ['nested', 'Inside a closed section'],
    ['by-label', 'Named by aria-labelledby'],
    ['until-found', 'Hidden until found'],
  ];
  for (const [, quote] of targets) {
    await addComment(port, pageId, { quote });
  }
  await addComment(port, pageId, { quote: 'Nothing names this panel' });
  const pick = async (number) => {
    await navigate(url);
    await waitFor(() => inPage(`return document.readyState === 'complete'`));
    await waitFor(() => shell(`return q('.cgroup b')?.textContent === '5'`));
    await shell(`tool('Comments').click(); return 1`);
    await waitFor(() => shell(`return qa('.listpop .citem').length === 5`));
    await shell(
      `qa('.listpop .citem').find((row) => row.querySelector('.mp').textContent === '${number}').click(); return 1`,
    );
  };
  for (const [at, [id, quote]] of targets.entries()) {
    await pick(at + 1);
    const shown = await waitFor(async () => {
      const isVisible = await inPage(`return document.getElementById('${id}').checkVisibility()`);
      const isOpen = await shell(`return q('.pop .tnum')?.textContent === '#${at + 1}' && !!q('button.pin')`);
      return isVisible && isOpen;
    });
    check(`picking a comment from the list shows its hidden target: ${quote}`, shown);
  }
  check('revealing until-found content fires beforematch', await inPage(`return document.body.dataset.matched`));

  await pick(5);
  await waitFor(() => shell(`return !q('.listpop')`));
  check(
    'a panel nothing names stays hidden',
    await inPage(`return !document.getElementById('loose').checkVisibility()`),
  );
}

async function pinsInCollapsibles(setup) {
  const { tab, check, port } = setup;
  const { shell, inPage, navigate } = tab;
  const { url, pageId } = openPage(setup, 'collapsibles.html', COLLAPSIBLES, 'Collapsibles');
  await addComment(port, pageId, { quote: 'Text in the open section' });
  await addComment(port, pageId, { quote: 'Text in the closed section' });
  await addComment(port, pageId, { selector: '#hidden-note', x: 0.5, y: 0.5 });
  await navigate(url);
  await waitFor(() => inPage(`return document.readyState === 'complete'`));
  await waitFor(() => shell(`return q('.cgroup b')?.textContent === '3'`));
  check(
    'pins inside a section closed from the start stay hidden',
    await waitFor(async () => (await pinCount(shell)) === 1),
    `${await pinCount(shell)} pins`,
  );

  await inPage(`document.getElementById('open').open = false; return 1`);
  check(
    'closing a section hides its pin',
    await waitFor(async () => (await pinCount(shell)) === 0),
    `${await pinCount(shell)} pins`,
  );

  await inPage(`document.getElementById('shut').open = true; return 1`);
  const placed = await waitFor(async () => {
    const tops = await shell(`return qa('button.pin').map((pin) => pin.getBoundingClientRect().top)`);
    const text = await inPage(`return document.getElementById('hidden-note').getBoundingClientRect().top`);
    return tops.length === 2 && tops.every((top) => Math.abs(top - text) < 50) && { tops, text };
  });
  check('opening a section brings its pins back, on its text', placed, JSON.stringify(placed));
}

export async function pinsOnHiddenText(setup) {
  const { tab, check } = setup;
  const { shell, inPage, navigate } = tab;
  const { url, pageId } = openPage(setup, 'tabs.html', TABS, 'Two tabs');
  await addComment(setup.port, pageId, { quote: 'Only on the second tab' });
  await navigate(url);
  await waitFor(() => inPage(`return !!document.getElementById('tucked')`));
  const pins = () => pinCount(shell);
  await waitFor(() => shell(`return q('.cgroup b')?.textContent === '1'`));
  await waitFor(() => inPage(`return document.readyState === 'complete'`));
  check('a comment on text in a closed tab draws no pin', (await pins()) === 0, `${await pins()} pins`);

  await inPage(`document.getElementById('second').click(); return 1`);
  const placed = await waitFor(async () => {
    const pin = await shell(`const p = q('button.pin'); return p ? p.getBoundingClientRect().top : null`);
    const text = await inPage(`return document.getElementById('tucked').getBoundingClientRect().top`);
    return pin !== null && Math.abs(pin - text) < 50 && { pin, text };
  });
  check('opening the tab brings the pin back, on its text', placed, JSON.stringify(placed));

  await inPage(`document.getElementById('first').click(); return 1`);
  check('closing the tab hides the pin again', await waitFor(async () => (await pins()) === 0));

  await pinsInCollapsibles(setup);
  await revealFromList(setup);
}
