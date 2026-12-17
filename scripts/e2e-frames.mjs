import fs from 'node:fs';
import path from 'node:path';
import { pageLink, waitFor } from './e2e-lib.mjs';

const MOCKUP = `<!doctype html><title>Email at two widths</title>
<style>body { font: 16px system-ui; margin: 24px; } iframe { border: 1px solid #ccc; display: block; margin: 16px 0; }</style>
<h1>Email at two widths</h1>
<p id="intro">The same email, wide and narrow.</p>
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

const inPhone = (inPage, code) =>
  inPage(
    `const d = document.getElementById('phone').contentDocument; if (!d?.getElementById('hello')) return null; ${code}`,
  );

const phoneBox = (inPage, id) =>
  inPhone(
    inPage,
    `const f = document.getElementById('phone').getBoundingClientRect(); const r = d.getElementById(${JSON.stringify(id)}).getBoundingClientRect(); return { x: f.left + 1 + r.left, y: f.top + 1 + r.top, right: f.left + 1 + r.right, height: r.height }`,
  );

const sendComment = async ({ cdp, shell }, text) => {
  await waitFor(() => shell(`return !!q('.pop textarea')`));
  await shell(`q('.pop textarea').focus(); return 1`);
  await cdp('Input.insertText', { text });
  await shell(`sendBtn().click(); return 1`);
};

export async function commentsInFrames({ tab, check, fusen, api, project, port: PORT, shellURL }) {
  const { cdp, shell, inPage, navigate, click } = tab;
  fs.writeFileSync(path.join(project, 'mockup.html'), MOCKUP);
  const url = fusen('open', 'mockup.html', '--session', 'e2e', '--title', 'Email at two widths').match(
    pageLink(PORT),
  )[0];
  const pageId = url.match(/p_[0-9a-f]+/)[0];
  const threads = async () => {
    const view = await api(`/api/pages/${pageId}`);
    return view.threads;
  };
  await navigate(url);
  check('the mockup frames load their email', await waitFor(() => inPhone(inPage, 'return true'), 6000));

  await inPhone(
    inPage,
    `const t = d.getElementById('hello').firstChild; const r = d.createRange(); r.setStart(t, 0); r.setEnd(t, 12); d.getSelection().removeAllRanges(); d.getSelection().addRange(r); d.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); return 1`,
  );
  check('selecting text inside a frame shows the Comment bubble', await waitFor(() => shell(`return !!q('.bubble')`)));
  await shell(`q('.bubble').click(); return 1`);
  await sendComment(tab, 'Say who is waiting');
  check('the comment posts and its pin appears', await waitFor(() => shell(`return qa('button.pin').length === 1`)));
  const [quoted] = await threads();
  check(
    'the comment remembers the quote and the frame it is in',
    quoted?.anchor?.quote === 'Seven people' && quoted.anchor.frame === '#phone',
    JSON.stringify(quoted?.anchor),
  );
  const isPinNear = async (box) => {
    const pin = await shell(`const r = q('button.pin').getBoundingClientRect(); return { x: r.left, y: r.top }`);
    return Math.abs(pin.y - box.y) < 50 && pin.x > box.x - 10 && pin.x < box.right + 60;
  };
  const hello = await phoneBox(inPage, 'hello');
  check('the pin sits on the quoted text inside the frame', await isPinNear(hello), JSON.stringify(hello));
  check(
    'the quote is highlighted inside the frame',
    await waitFor(() => inPhone(inPage, `return d.defaultView.CSS.highlights.get('fusen')?.size === 1`)),
  );

  await navigate(url);
  check(
    'after a reload the pin finds its way back into the frame',
    (await waitFor(() => shell(`return qa('button.pin').length === 1`), 6000)) &&
      (await waitFor(async () => isPinNear(await phoneBox(inPage, 'hello')))),
  );

  await shell(`tool('Comment').click(); return 1`);
  check(
    'the comment cursor reaches into the frames',
    await waitFor(() => inPhone(inPage, `return d.documentElement.dataset.fusenMode === 'comment'`)),
  );
  const note = await phoneBox(inPage, 'note');
  await click(note.x + 20, note.y + note.height / 2);
  await sendComment(tab, 'Make this bold');
  check(
    'clicking inside a frame pins a comment there',
    await waitFor(() => shell(`return qa('button.pin').length === 2`)),
  );
  const all = await threads();
  const pinned = all.find((thread) => !thread.anchor?.quote);
  check(
    'the pinned comment remembers the element and the frame',
    pinned?.anchor?.frame === '#phone' && pinned.anchor.selector === '#note',
    JSON.stringify(pinned?.anchor),
  );
  await shell(`q('.toolbar .tool.on')?.click(); return 1`);
  check(
    'the comment cursor leaves the frames too',
    await waitFor(() => inPhone(inPage, `return d.documentElement.dataset.fusenMode === undefined`)),
  );
  await cdp('Page.navigate', { url: shellURL });
  await waitFor(() => shell(`return qa('button.pin').length >= 1`), 6000);
}
