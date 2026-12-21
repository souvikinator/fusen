import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { standInAgents } from './e2e-agents.mjs';
import { connect, driverFor, finisher, pageLink, waitFor } from './e2e-lib.mjs';

const SESSION = 'e2e-noanswer';
const PAGE = `<!doctype html><title>No answer</title>
<style>body{margin:0;font:16px/1.5 sans-serif} p{margin:0;padding:24px 40px}</style>
<p id="first">The first sentence the agent is asked about.</p>
<p id="second">The second sentence the agent is asked about.</p>`;

const STOPPED_NOTE = 'The agent stopped before it answered.';

// What a thread looks like on screen: its label, its note and button for asking again.
const threadView = (shell) =>
  shell(
    `return { label: q('.pop .label')?.textContent ?? '', note: q('.pop .unanswered .note')?.textContent ?? '', button: q('.pop .unanswered .btn.ghost')?.textContent ?? '', noteAboveReplyBox: !!q('.pop .unanswered')?.compareDocumentPosition(q('.pop .rbox')) }`,
  );

// A guest never learns what the agent does with the owner's asks, so the mark must not reach them.
async function guestSees({ chrome, shots, link, check }) {
  const guest = driverFor(await connect(await chrome.newTab()), shots);
  await guest.start();
  await guest.cdp('Page.navigate', { url: link });
  await waitFor(() => guest.shell(`return qa('button.pin').length === 1`));
  const pin = await guest.shell(`return q('button.pin').className`);
  await guest.shell(`q('button.pin').click(); return 1`);
  await waitFor(() => guest.shell(`return !!q('.pop .tnum')`));
  const seen = await threadView(guest.shell);
  await guest.shell(`tool('Comments').click(); return 1`);
  const listed = await waitFor(() =>
    guest.shell(`return qa('.listpop .citem').map((row) => row.textContent).join(' | ')`),
  );
  check(
    'a guest sees no label, note or button for it: not on the pin, in the thread or in the list',
    !pin.includes('noanswer') &&
      seen.label === '' &&
      seen.note === '' &&
      seen.button === '' &&
      !listed.includes('No answer'),
    JSON.stringify({ pin, seen, listed }),
  );
  guest.close();
}

async function publishedOnWifi({ port, pageId }) {
  const call = async (route, body) => {
    const response = await fetch(`http://127.0.0.1:${port}/api/pages/${pageId}/${route}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-fusen': '1' },
      body: JSON.stringify(body),
    });
    return { ok: response.ok, body: await response.json() };
  };
  const to = ['wifi'];
  const preview = await call('publish/preview', { to });
  const published = await call('publish', { checksum: preview.body.checksum, to });
  return published.ok ? published.body.targets.find((target) => target.name === 'wifi')?.link : undefined;
}

export async function noAnswer({ check, tab, fusen, api, project, env, bin, port, chrome, shots, shellURL }) {
  const { shell } = tab;
  const { onFinish, finish } = finisher();
  const agent = standInAgents({ bin, env, project, onFinish });
  fs.writeFileSync(path.join(project, 'no-answer.html'), PAGE);
  const opened = fusen('open', 'no-answer.html', '--session', SESSION, '--title', 'No answer');
  const url = opened.match(pageLink(port))[0];
  const pageId = url.match(/p_[0-9a-f]+/)[0];
  const post = async (fields) => {
    const response = await fetch(`http://127.0.0.1:${port}/api/pages/${pageId}/comments`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-fusen': '1' },
      body: JSON.stringify(fields),
    });
    const { comment } = await response.json();
    return comment;
  };
  const isMarked = async (comment) => {
    const { threads } = await api(`/api/pages/${pageId}`);
    return Boolean(threads.find((thread) => thread.id === comment.id).unansweredAt);
  };
  const agentState = async () => {
    const { agent: present } = await api(`/api/pages/${pageId}`);
    return present.state;
  };
  const askAbout = (body, selector) => post({ body, ask: true, anchor: { quote: body.slice(0, 5), selector } });
  const answer = (comment, text) =>
    execFileSync(bin, ['reply', comment.id, text], { env: { ...env, FUSEN_SESSION: SESSION }, cwd: project });
  const pinState = (number) =>
    shell(
      `return q('button.pin[aria-label="Comment ${number}"]')?.className.split(' ').filter((name) => name && name !== 'pin' && name !== 'open').join(' ') ?? ''`,
    );
  const openFirstThread = async () => {
    await shell(`q('.pop .hb[aria-label=Close]')?.click(); return 1`);
    await waitFor(async () => !(await shell(`return !!q('.pop')`)));
    await shell(`q('button.pin[aria-label="Comment 1"]').click(); return 1`);
    await waitFor(() => shell(`return q('.pop .tnum')?.textContent === '#1'`));
  };

  try {
    await tab.navigate(url);
    const proc = agent(SESSION);
    // The agent got a listener from the turn it is in, and when that turn ends the listener waits for comments.
    const endsTurn = async () => {
      proc.run('turn-ended');
      await waitFor(async () => (await agentState()) === 'listening');
    };
    // What a listener's hand-over leads to: the agent reports its earlier turn's end once more, as Pi does,
    // then the turn that got the ask starts, with a listener of its own.
    const takesTurn = async () => {
      proc.run('turn-ended');
      await waitFor(async () => (await agentState()) === 'offline');
      const listener = proc.run('listen');
      await waitFor(async () => (await agentState()) === 'working');
      return listener;
    };
    const first = proc.run('listen');
    await waitFor(async () => (await agentState()) === 'working');
    await endsTurn();

    // The agent gets the ask, and the turn it wakes into ends with no answer (Esc, an API error, a kill).
    const stopped = await askAbout('The first sentence', '#first');
    check(
      'the waiting listener hands the agent the ask and wakes it',
      await waitFor(() => first.code() === 2),
      first.stderr(),
    );
    const second = await takesTurn();
    check(
      'while the turn that got the ask runs, the pin says the agent is on it, and it is counted as work in progress',
      (await waitFor(async () => (await pinState(1)) === 'working')) &&
        (await waitFor(() => shell(`return named(q('.status')) === 'Agent is working on 1'`))),
      `${await pinState(1)}, ${await shell(`return named(q('.status'))`)}`,
    );
    await openFirstThread();
    await shell(`q('.pop .msg .mdel').click(); return 1`);
    check(
      'deleting an ask the agent is working on warns that its answer will be dropped',
      await waitFor(() =>
        shell(
          `return q('.pop .rowconfirm span')?.textContent === 'This deletes the whole thread. The agent is working on this. Its answer will be dropped.'`,
        ),
      ),
      await shell(`return q('.pop .rowconfirm span')?.textContent ?? ''`),
    );
    await shell(`q('.pop .rowconfirm .btn:not(.danger)').click(); return 1`);
    await endsTurn();
    check(
      'once that turn ends with no answer, the pin says so',
      await waitFor(async () => (await pinState(1)) === 'noanswer'),
      await pinState(1),
    );
    check('the mark is in the thread record', await isMarked(stopped));
    check(
      'the stopped ask is not counted as work in progress',
      await waitFor(() => shell(`return named(q('.status')).startsWith('Agent is listening')`)),
      await shell(`return named(q('.status'))`),
    );

    await openFirstThread();
    const inThread = await threadView(shell);
    check(
      'the thread says No answer after its number, with the note and Ask again above the reply box',
      inThread.label === 'No answer' &&
        inThread.note === STOPPED_NOTE &&
        inThread.button === 'Ask again' &&
        inThread.noteAboveReplyBox,
      JSON.stringify(inThread),
    );
    await shell(`q('.pop .msg .mdel').click(); return 1`);
    check(
      'deleting it asks without the warning: no answer is on its way',
      await waitFor(() => shell(`return q('.pop .rowconfirm span')?.textContent === 'This deletes the whole thread.'`)),
      await shell(`return q('.pop .rowconfirm span')?.textContent ?? ''`),
    );
    await shell(`q('.pop .rowconfirm .btn:not(.danger)').click(); return 1`);
    await shell(`q('.pop .hb[aria-label=Close]').click(); return 1`);
    await shell(`tool('Comments').click(); return 1`);
    check(
      'the Comments list shows the same label',
      await waitFor(() =>
        shell(
          `return q('.listpop .citem .label')?.textContent === 'No answer' && q('.listpop .citem .mp').classList.contains('noanswer')`,
        ),
      ),
    );
    await shell(`tool('Comments').click(); return 1`);

    const link = await publishedOnWifi({ port, pageId });
    if (link) {
      await guestSees({ chrome, shots, link, check });
      await tab.cdp('Page.bringToFront');
    } else {
      console.log('SKIP the guest part of no answer: no wifi address on this machine');
    }

    // Ask again hands the same ask to the agent that listens, and nothing sends it by itself.
    await openFirstThread();
    await shell(`q('.pop .unanswered .btn.ghost').click(); return 1`);
    check(
      'Ask again hands the same ask to the agent that listens',
      (await waitFor(() => second.code() === 2)) && second.stderr().includes('The first sentence'),
      second.stderr(),
    );
    check(
      'the label, the note and the button go',
      await waitFor(async () => {
        const view = await threadView(shell);
        return view.label !== 'No answer' && view.note === '' && view.button === '';
      }),
      JSON.stringify(await threadView(shell)),
    );
    check('the mark is gone from the thread record', !(await isMarked(stopped)));

    // The agent answers in the turn that got the ask the second time, so that turn's end leaves no mark.
    const third = await takesTurn();
    answer(stopped, 'The number is right.');
    check(
      'the answer shows in the thread',
      await waitFor(() => shell(`return qa('.pop .msg .av.agent').length === 1`)),
    );
    await endsTurn();
    check(
      'a turn that ends after its answer leaves no mark',
      !(await isMarked(stopped)) && (await pinState(1)) === '',
      await pinState(1),
    );

    // An answer that comes after the mark takes the mark off.
    await shell(`q('.pop .hb[aria-label=Close]').click(); return 1`);
    const late = await askAbout('The second sentence', '#second');
    await waitFor(() => third.code() === 2);
    await takesTurn();
    await endsTurn();
    check(
      'a second ask whose turn ended unanswered is marked too',
      await waitFor(async () => (await pinState(2)) === 'noanswer'),
      await pinState(2),
    );
    answer(late, 'Late, but right.');
    check(
      'when the agent answers anyway, the label goes away',
      await waitFor(async () => (await pinState(2)) === ''),
      await pinState(2),
    );
    await tab.navigate(shellURL);
  } finally {
    finish();
  }
}
