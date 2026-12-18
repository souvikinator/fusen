import { once } from 'node:events';
import { sleep, waitFor } from './e2e-lib.mjs';

const handedOver = async ({ child, said }) => {
  let code = 'timeout';
  try {
    [code] = await once(child, 'exit', { signal: AbortSignal.timeout(8000) });
  } catch {
    child.kill();
  }
  return { code, text: said.join('') };
};

async function pageIsIsolated({ tab, check, port: PORT }) {
  const { evalIn, shell, inPage } = tab;
  const hostile = JSON.parse(
    (await waitFor(() => inPage(`return document.getElementById('hostile').textContent`))) || '{}',
  );
  check('page script cannot read the API', !String(hostile.overview).startsWith('status 200'), hostile.overview);
  check(
    'page script cannot open files',
    !String(hostile.openFile).includes('API_KEY') && !String(hostile.openFile).startsWith('status 200'),
    hostile.openFile,
  );
  check('page script cannot take comments', !String(hostile.pending).startsWith('status 200'), hostile.pending);
  check('hidden sibling file not served', String(hostile.envFile).startsWith('status 404'), hostile.envFile);
  check(
    'page script cannot touch the shell document',
    String(hostile.shellDocument).startsWith('blocked'),
    hostile.shellDocument,
  );
  check(
    'page script cannot read the shell storage',
    String(hostile.shellStorage).startsWith('blocked'),
    hostile.shellStorage,
  );
  const fakeComposer = await shell(`return !!q('.pop textarea')`);
  check('a page posting a fake pin gets nowhere', !fakeComposer);
  await shell(`btn('Cancel')?.click(); return 1`);
  const frameInfo = await shell(
    `return { src: document.querySelector('#fusen-page').src, sandbox: document.querySelector('#fusen-page').getAttribute('sandbox') }`,
  );
  check(
    'page framed from the content port, on the same host as fusen',
    frameInfo.src.startsWith(`http://fusen.localhost:${PORT + 2}/c/`),
    frameInfo.src,
  );
  check(
    'frame sandboxed without top navigation',
    frameInfo.sandbox.includes('allow-top-navigation-by-user-activation') &&
      !frameInfo.sandbox.includes('allow-top-navigation '),
    frameInfo.sandbox,
  );
  const tabTitle = await evalIn(null, 'return document.title');
  check('tab title comes from the page', tabTitle.startsWith('Latency RCA'), tabTitle);
  await waitFor(() => shell(`return (q('.toolbar .pagename .t')?.textContent ?? '') !== ''`));
  const bar = await shell(
    `const name = q('.toolbar .pagename'); return { names: qa('.toolbar button').map((b) => named(b)), quiet: qa('.toolbar button.tool').every((b) => b.textContent.trim() === '' && b.dataset.tip === named(b)), pages: name && { tag: name.tagName, popup: name.getAttribute('aria-haspopup'), title: name.querySelector('.t')?.textContent ?? '', afterGrip: name.previousElementSibling?.classList.contains('grip') }, status: named(q('.toolbar .status')) }`,
  );
  check(
    'the toolbar is a grip, the page name, Comment and Comments, icons with tooltips, then the agent status',
    bar.names.join(',') === 'Move the bar (arrow keys, Home to reset),Pages (P),Comment (C),Comments,Share,More' &&
      bar.quiet &&
      bar.status.startsWith('Agent isn’t connected'),
    JSON.stringify(bar),
  );
  check(
    'the page name, next to the grip, names the page and opens Pages',
    bar.pages?.tag === 'BUTTON' &&
      bar.pages.popup === 'dialog' &&
      bar.pages.title.startsWith('Latency RCA') &&
      bar.pages.afterGrip,
    JSON.stringify(bar.pages),
  );
}

async function firstComment({ tab, check, api, pageId }) {
  const { cdp, evalIn, shell, inPage, shot, click } = tab;
  await shot('01-desktop-loaded');

  await shell(`tool('Comment').click(); return 1`);
  check(
    'comment cursor in the page',
    await waitFor(async () => (await inPage(`return document.documentElement.dataset.fusenMode`)) === 'comment'),
  );
  check(
    'the Comment tool shows it is on, and a hint says what to do',
    await waitFor(() =>
      shell(
        `return tool('Comment').getAttribute('aria-pressed') === 'true' && /Click anywhere on the page/.test(q('.toast.hint')?.textContent ?? '')`,
      ),
    ),
  );
  const lead = await inPage(
    `const r = document.getElementById('lead').getBoundingClientRect(); return { x: r.left + 40, y: r.top + 8 }`,
  );
  await click(lead.x, lead.y);
  const composerOpen = await waitFor(() => shell(`return !!q('.pop textarea')`));
  check('click in the page opens the composer in the shell', composerOpen);
  await shell(`q('.pop textarea').focus(); return 1`);
  check(
    'a focused box has its border as its only focus mark',
    await shell(
      `const box = q('.pop textarea'); const ink = getComputedStyle(q('.ui')).color; return getComputedStyle(box).outlineStyle === 'none' && getComputedStyle(box).borderTopColor === ink`,
    ),
  );
  check(
    'the send button says Comment and is off while the box is empty',
    await shell(
      `return sendBtn().disabled && sendBtn().textContent.trim() === 'Comment' && q('.pop textarea').getAttribute('aria-label') === 'Comment'`,
    ),
  );
  await cdp('Input.insertText', { text: 'Show p95 too' });
  check('the send button comes on with text', await shell(`return !sendBtn().disabled`));
  const boxAt = () =>
    shell(
      `const r = q('.pop').getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), q('.pop textarea').value]`,
    );
  const before = await boxAt();
  await inPage(`parent.postMessage({ fusen: 'pin', anchor: { quote: 'fake' }, x: 400, y: 400 }, '*'); return 1`);
  await sleep(300);
  const after = await boxAt();
  check(
    'a page posting a pin cannot move a comment box that is open',
    JSON.stringify(after) === JSON.stringify(before),
    JSON.stringify({ before, after }),
  );
  const lineHeight = await shell(`return q('.pop textarea').offsetHeight`);
  const pressEnter = async (modifiers = 0) => {
    await cdp('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 13,
      text: '\r',
      modifiers,
    });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  };
  for (let line = 0; line < 3; line += 1) {
    await pressEnter(8);
  }
  const grown = await shell(
    `const box = q('.pop textarea'); return { lines: box.value.split('\\n').length, height: box.offsetHeight }`,
  );
  check(
    'Shift+Enter adds lines without posting, and the box grows',
    grown.lines === 4 && grown.height > lineHeight && (await shell(`return !!q('.pop textarea')`)),
    JSON.stringify({ ...grown, lineHeight }),
  );
  await pressEnter();
  const pinShown = await waitFor(() => shell(`return qa('button.pin').length === 1`));
  check('pin appears after posting, and the composer closes', pinShown && !(await shell(`return !!q('.pop')`)));
  if (!pinShown) {
    console.log('HEARD', JSON.stringify(await evalIn(null, 'return window.__heard.slice(-12)'), null, 1));
  }
  const view = await api(`/api/pages/${pageId}`);
  check(
    'a plain comment is stored as posted, not as a question for the agent',
    view.threads.length === 1 &&
      view.threads[0].status === 'posted' &&
      !view.threads[0].sentAt &&
      view.threads[0].anchor?.selector?.includes('lead'),
    JSON.stringify(view.threads[0]),
  );
  await shell(`q('button.pin').click(); return 1`);
  check(
    'my own plain thread offers Delete on its message, and nothing in the header',
    await waitFor(() =>
      shell(
        `return !!q('.pop .msg .mdel[aria-label="Delete message"]') && !q('.pop .thead .hb[aria-label=Delete]') && !q('.pop .label')`,
      ),
    ),
  );
  await shell(`q('.pop .hb[aria-label=Close]').click(); return 1`);
  return lead;
}

async function pinFollowsScroll({ tab, check, lead }) {
  const { cdp, shell, inPage } = tab;
  const pinBefore = await shell(
    `const r = q('button.pin').getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top) }`,
  );
  check(
    'pin sits on the paragraph',
    Math.abs(pinBefore.x - lead.x) < 40 && Math.abs(pinBefore.y + 28 - lead.y) < 40,
    JSON.stringify({ pinBefore, lead }),
  );
  await cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 600, y: 400, deltaX: 0, deltaY: 300 });
  await waitFor(async () => (await inPage(`return scrollY`)) >= 300);
  await waitFor(
    async () => (await shell(`return Math.round(q('button.pin').getBoundingClientRect().top)`)) !== pinBefore.y,
  );
  const pinAfter = await shell(
    `const r = q('button.pin').getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top) }`,
  );
  const pageScroll = await inPage(`return scrollY`);
  check(
    'pin follows the page scroll',
    pageScroll > 0 && Math.abs(pinBefore.y - pinAfter.y - pageScroll) <= 2,
    JSON.stringify({ pinBefore, pinAfter, pageScroll }),
  );
  await inPage(`scrollTo(0, 0); return 1`);
  await waitFor(async () => (await inPage(`return scrollY`)) === 0);
}

async function askFromSelection({ tab, check, api, pageId, focused, modeRows, openModes, pickMode }) {
  const { cdp, shell, inPage, pressKey } = tab;
  await shell(`q('.toolbar .tool.on')?.click(); return 1`);
  await inPage(
    `const t = document.getElementById('title').firstChild; const r = document.createRange(); r.setStart(t, 0); r.setEnd(t, 7); getSelection().removeAllRanges(); getSelection().addRange(r); document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); return 1`,
  );
  const bubble = await waitFor(() => shell(`return !!q('.bubble')`));
  check('selecting text shows the Comment bubble', bubble);
  await shell(`q('.bubble').click(); return 1`);
  await waitFor(() => shell(`return !!q('.pop textarea')`));
  await shell(`q('.pop textarea').focus(); return 1`);
  await cdp('Input.insertText', { text: 'Name the service' });
  check('the arrow next to the send button opens who sees it', await openModes());
  const ownerModes = await modeRows();
  check(
    'the choices are Comment, Ask agent and Ask agent privately',
    ownerModes.join(',') === 'Comment,Ask agent,Ask agent privately',
    ownerModes.join(','),
  );
  await pressKey('Escape');
  check(
    'Escape in the box closes only the menu, and the text stays',
    (await waitFor(() => shell(`return !q('.splitmenu') && !!q('.pop textarea')`))) &&
      (await shell(`return q('.pop textarea').value === 'Name the service'`)),
  );
  await shell(`q('.caret').focus(); return 1`);
  await pressKey('Enter');
  check(
    'Enter on the arrow opens the menu with focus on the first choice',
    await waitFor(async () => (await focused()) === 'Comment' && (await shell(`return !!q('.splitmenu')`))),
    await focused(),
  );
  await pressKey('Escape');
  check(
    'Escape in the menu closes it, keeps the text and puts focus back on the arrow',
    (await waitFor(async () => (await focused()) === 'Who sees it')) &&
      (await shell(`return !q('.splitmenu') && q('.pop textarea').value === 'Name the service'`)),
    await focused(),
  );
  check('picking Ask agent turns the button into Ask agent', await pickMode('Ask agent'));
  check(
    'the box says everyone sees the question, and the button is the agent colour',
    await shell(
      `return q('.pop textarea').placeholder === 'Ask the agent. Everyone sees it.' && sendBtn().classList.contains('red')`,
    ),
  );
  await shell(`sendBtn().click(); return 1`);
  await waitFor(() => shell(`return qa('button.pin').length === 2`));
  check(
    'with no agent listening, the ask is saved and says it will wait',
    await waitFor(() => shell(`return /goes to the agent once one is listening/.test(q('.toast')?.textContent ?? '')`)),
  );
  check('the asked pin turns red at once', await shell(`return qa('button.pin.queued').length === 1`));
  const view = await api(`/api/pages/${pageId}`);
  const askThread = view.threads.find((t) => t.anchor?.quote === 'Latency');
  check(
    'the ask is stored with its quote, waiting for the agent',
    askThread?.status === 'sent' && Boolean(askThread.sentAt),
    JSON.stringify(askThread),
  );
  const highlighted = await inPage(`return CSS.highlights.get('fusen')?.size ?? 0`);
  check('quoted text highlighted in the page', highlighted >= 1, String(highlighted));
  check('selection cleared after posting', (await inPage(`return getSelection().isCollapsed`)) === true);
  await shell(`q('button.pin.queued').click(); return 1`);
  check(
    'a queued thread says it waits for the agent, and the owner can delete it',
    await waitFor(() =>
      shell(`return q('.pop .label')?.textContent === 'Waits for the agent' && !!q('.pop .msg .mdel')`),
    ),
  );
  await shell(`q('.pop .hb[aria-label=Close]').click(); return 1`);
  return askThread;
}

async function agentAnswers({ tab, check, fusen, api, pageId, agentListens, askThread }) {
  const { shell, shot } = tab;
  const first = await handedOver(agentListens());
  check(
    'a listening agent gets the waiting ask at once, and only the ask',
    first.code === 2 && first.text.includes('Name the service') && !first.text.includes('Show p95 too'),
    `exit ${first.code}`,
  );
  const view = await api(`/api/pages/${pageId}`);
  check(
    'the hook confirmed delivery',
    view.threads.find((t) => t.id === askThread.id)?.status === 'delivered' && view.threads.every((t) => !t.handoffId),
    view.threads.map((t) => t.status).join(','),
  );
  check(
    'the agent shows as working: a spinner, Working, and the line on top of the bar',
    await waitFor(
      () =>
        shell(
          `return !!q('.toolbar.busy') && !!q('.status .spin') && q('.status').textContent.includes('Working') && named(q('.status')) === 'Agent is working on 1'`,
        ),
      5000,
    ),
  );
  check(
    'the asked pin pulses and shows the agent typing',
    await waitFor(() => shell(`return !!q('button.pin.working .typing')`)),
  );
  await shell(`q('button.pin.working').click(); return 1`);
  check(
    'the thread says the agent is on it, and that it is writing',
    await waitFor(() => shell(`return q('.pop .label')?.textContent === 'Agent is on it' && !!q('.pop .typerow')`)),
  );
  await shell(`q('.pop .hb[aria-label=Close]').click(); return 1`);
  await shell(`qa('button.pin').find((pin) => parseInt(pin.textContent) === 1).click(); return 1`);
  await waitFor(() => shell(`return q('.pop .tnum')?.textContent === '#1'`));
  fusen('reply', askThread.id, 'The service is checkout-api');
  check(
    'while another thread is open, the answer comes in without a toast over it',
    (await waitFor(() => shell(`return named(tool('Comments')).endsWith(', 1 new')`), 5000)) &&
      (await shell(`return !q('.toast')?.textContent.includes('Agent answered')`)),
    await shell(`return q('.toast')?.textContent ?? ''`),
  );
  await shell(`q('.pop .hb[aria-label=Close]').click(); return 1`);
  check(
    'once it closes, the answer pops up by the bar, with Show',
    await waitFor(
      () => shell(`return q('.toast')?.textContent.startsWith('Agent answered on 2') && !!btn('Show')`),
      5000,
    ),
    await shell(`return q('.toast')?.textContent ?? ''`),
  );
  check(
    'the Comments tool marks the unread thread, and says how many',
    await shell(`return !!tool('Comments').querySelector('.newdot') && named(tool('Comments')).endsWith(', 1 new')`),
    await shell(`return named(tool('Comments'))`),
  );
  await shell(`btn('Show').click(); return 1`);
  check(
    'Show opens the thread with the answer, and the thread offers Resolve',
    await waitFor(() =>
      shell(
        `return q('.pop .tnum')?.textContent === '#2' && qa('.pop .msg .av.agent').length === 1 && !!q('.pop .hb[aria-label=Resolve]') && !q('.pop .typerow')`,
      ),
    ),
  );
  await shot('02-desktop-thread');
  await shell(`q('.pop .hb[aria-label=Close]').click(); return 1`);
  check(
    'reading it clears the mark',
    await waitFor(() =>
      shell(`return !tool('Comments').querySelector('.newdot') && !named(tool('Comments')).includes('new')`),
    ),
  );
}

async function askPrivately({ tab, check, fusen, api, pageId, agentListens, pickMode }) {
  const { cdp, shell } = tab;
  await shell(`qa('button.pin').find((pin) => parseInt(pin.textContent) === 1).click(); return 1`);
  await waitFor(() => shell(`return q('.pop .tnum')?.textContent === '#1'`));
  check('a thread opens with the box on Reply', await shell(`return sendBtn().textContent.trim() === 'Reply'`));
  await shell(`q('.pop textarea').focus(); return 1`);
  await cdp('Input.insertText', { text: 'Is p95 worth adding?' });
  check('picking Ask agent privately', await pickMode('Ask agent privately'));
  check(
    'the box turns private and says only you and the agent see it',
    await shell(
      `return !!q('.pop .rbox.priv') && q('.pop .privnote')?.textContent === 'Only you and the agent see this'`,
    ),
  );
  await shell(`sendBtn().click(); return 1`);
  check(
    'the private question sits in a lane after the first message, in order',
    await waitFor(() =>
      shell(
        `const parts = [...q('.pop .msgs').children].map((part) => part.className.split(' ')[0]); return parts.join(',') === 'msg,lane' && q('.pop .lane').textContent.includes('Is p95 worth adding?')`,
      ),
    ),
  );
  await shell(`q('.pop .hb[aria-label=Close]').click(); return 1`);
  await shell(`qa('button.pin').find((pin) => parseInt(pin.textContent) === 1).click(); return 1`);
  check(
    'opening the thread again puts the box back on Reply',
    await waitFor(() =>
      shell(`return q('.pop .tnum')?.textContent === '#1' && sendBtn().textContent.trim() === 'Reply'`),
    ),
  );
  await shell(`q('.pop .hb[aria-label=Close]').click(); return 1`);
  const second = await handedOver(agentListens());
  check(
    'the agent is told the question is private',
    second.code === 2 && second.text.includes('Is p95 worth adding?') && second.text.includes('It is private'),
    `exit ${second.code}`,
  );
  const view = await api(`/api/pages/${pageId}`);
  const privateAsk = view.threads.flatMap((t) => t.replies).find((reply) => reply.body === 'Is p95 worth adding?');
  fusen('reply', privateAsk.id, 'Yes, p95 shows the slow tail');
  fusen('reply', privateAsk.id, 'The p99 alert is noisy too');
  await shell(`qa('button.pin').find((pin) => parseInt(pin.textContent) === 1).click(); return 1`);
  check(
    'private answers join the lane, each with Make public',
    await waitFor(
      () => shell(`return qa('.pop .lane .msg').length === 3 && qa('.pop .lane .mini').length === 2`),
      5000,
    ),
  );
  await shell(`q('.pop .lane .mini').click(); return 1`);
  check(
    'Make public moves that answer and its question out of the lane, in order',
    await waitFor(() =>
      shell(
        `const parts = [...q('.pop .msgs').children].map((part) => part.className.split(' ')[0]); return parts.join(',') === 'msg,msg,msg,lane' && q('.pop .lane').textContent.includes('The p99 alert is noisy too')`,
      ),
    ),
    await shell(`return [...q('.pop .msgs').children].map((part) => part.className).join(',')`),
  );
  const firstThread = view.threads.find((thread) => thread.replies.some((reply) => reply.id === privateAsk.id));
  fusen('reply', firstThread.id, 'Added p95 to the chart, next to p99, in the same colours as the legend.');
  fusen(
    'reply',
    firstThread.id,
    'Also moved the alert thresholds into the table under the chart, so the numbers line up.',
  );
  check(
    'the open thread grows past its height as answers arrive',
    await waitFor(
      () =>
        shell(
          `const box = q('.pop .msgs'); return qa('.pop .msgs > .msg').length === 5 && box.scrollHeight > box.clientHeight`,
        ),
      5000,
    ),
  );
  await shell(`q('.pop .msgs').scrollTop = 0; return 1`);
  fusen('reply', firstThread.id, 'Done: the chart shows both now.');
  check(
    'a new reply scrolls the open thread down to it, even when it was scrolled up',
    await waitFor(
      () =>
        shell(
          `const box = q('.pop .msgs'); return box.lastElementChild.textContent.includes('Done: the chart shows both now.') && box.scrollHeight - box.clientHeight - box.scrollTop < 2`,
        ),
      5000,
    ),
    await shell(
      `const box = q('.pop .msgs'); return [box.scrollTop, box.scrollHeight - box.clientHeight].join(' of ')`,
    ),
  );
  await shell(`q('.pop .hb[aria-label=Close]').click(); return 1`);
}

async function listeningAgent({ tab, check, agentListens }) {
  const { shell } = tab;
  const idle = agentListens();
  const handOver = async () => {
    const result = await handedOver(idle);
    agentListens();
    return result;
  };
  check('a listening agent shows as a dot', await waitFor(() => shell(`return !!q('.status .dot.listening')`), 5000));

  await shell(`tool('Comments').click(); return 1`);
  check(
    'the Comments list has Open, Resolved and All',
    await waitFor(() =>
      shell(`return qa('.listpop [role=tab]').map((t) => t.textContent).join(',') === 'Open 2,Resolved 0,All 2'`),
    ),
    await shell(`return qa('.listpop [role=tab]').map((t) => t.textContent).join(',')`),
  );
  await shell(
    `qa('.listpop .citem').find((row) => row.querySelector('.mp').textContent.startsWith('2')).click(); return 1`,
  );
  check(
    'a row in the list goes to its thread and closes the list',
    await waitFor(() => shell(`return q('.pop .tnum')?.textContent === '#2' && !q('.listpop')`)),
  );
  await shell(`q('.pop .hb[aria-label=Resolve]').click(); return 1`);
  check(
    'Resolve closes the thread and hides its pin',
    await waitFor(() => shell(`return !q('.pop') && qa('button.pin').length === 1`)),
  );
  await shell(`tool('Comments').click(); return 1`);
  await waitFor(() => shell(`return !!q('.listpop')`));
  await shell(`qa('.listpop [role=tab]').find((t) => t.textContent.startsWith('Resolved')).click(); return 1`);
  check(
    'the Resolved tab lists it',
    await waitFor(() =>
      shell(`return qa('.listpop .citem').length === 1 && q('.listpop .citem .mp').classList.contains('resolved')`),
    ),
  );
  await shell(`tool('Comments').click(); return 1`);
  return { idle, handOver };
}

export async function commentsAndAgent(world) {
  const { shell } = world.tab;
  const SHORT = {
    Comment: 'Comment',
    Reply: 'Reply',
    'Ask agent': 'Ask agent',
    'Ask agent privately': 'Ask privately',
  };
  const modeRows = () =>
    shell(`return qa('.splitmenu [role=menuitemradio]').map((row) => row.querySelector('b').textContent)`);
  const openModes = async () => {
    await shell(`q('.caret').click(); return 1`);
    return waitFor(() => shell(`return !!q('.splitmenu')`));
  };
  const pickMode = async (label) => {
    await openModes();
    await shell(
      `qa('.splitmenu [role=menuitemradio]').find((row) => row.querySelector('b').textContent === ${JSON.stringify(label)}).click(); return 1`,
    );
    return waitFor(() =>
      shell(`return !q('.splitmenu') && sendBtn().textContent.trim() === ${JSON.stringify(SHORT[label])}`),
    );
  };
  const modes = { modeRows, openModes, pickMode };
  await pageIsIsolated(world);
  const lead = await firstComment(world);
  await pinFollowsScroll({ ...world, lead });
  const askThread = await askFromSelection({ ...world, ...modes });
  await agentAnswers({ ...world, askThread });
  await askPrivately({ ...world, ...modes });
  return listeningAgent(world);
}
