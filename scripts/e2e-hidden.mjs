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

export async function pinsOnHiddenText({ tab, check, fusen, project, port: PORT }) {
  const { shell, inPage, navigate } = tab;
  fs.writeFileSync(path.join(project, 'tabs.html'), TABS);
  const url = fusen('open', 'tabs.html', '--session', 'e2e', '--title', 'Two tabs').match(pageLink(PORT))[0];
  const pageId = url.match(/p_[0-9a-f]+/)[0];
  await fetch(`http://127.0.0.1:${PORT}/api/pages/${pageId}/comments`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-fusen': '1' },
    body: JSON.stringify({ body: 'Is this right?', anchor: { quote: 'Only on the second tab' } }),
  });
  await navigate(url);
  await waitFor(() => inPage(`return !!document.getElementById('tucked')`));
  const pins = () => shell(`return qa('button.pin').length`);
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
}
