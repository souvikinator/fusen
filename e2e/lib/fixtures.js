// Everything a test starts with: a sandbox, the fake model, the agent and the page it opened.
import { expect } from '@playwright/test';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { AGENTS } from '../agents/index.js';
import { base } from './base.js';
import { terminalChats } from './chat.js';
import { handOvers, startModel, transcript, wasTold } from './fake-model.js';
import { reviewPage } from './review-page.js';

const run = promisify(execFile);
const isOlder = (version, than) => version.localeCompare(than, 'en', { numeric: true }) < 0;

const LISTENING = /^Agent is listening/;
const NOT_CONNECTED = /^Agent isn’t connected/;

const PAGE = `<!doctype html><title>Pricing</title>
<h1 id="title">Pricing</h1>
<p id="first">The first plan costs nothing.</p>
<p id="second">The second plan costs ten.</p>
<p id="third">The third plan costs fifty.</p>
`;

function createWorld({ sandbox, agent, version, env, model, page, chats }) {
  let gates = 0;
  let outputs = 0;
  let outages = 0;
  const inProject = (file) => path.join(sandbox.project, file);
  const writePage = (name) => fs.writeFileSync(inProject(`${name}.html`), PAGE);
  const read = (file) => fs.readFileSync(inProject(file), 'utf8').trim();
  const written = async (file) => {
    await expect
      .poll(() => fs.existsSync(inProject(file)) && read(file), { message: `${file} is written` })
      .toBeTruthy();
    return read(file);
  };

  // With a session, the agent opens that earlier chat again.
  const startChat = async (session, command = agent.command(session)) => {
    // What a closed window started can go on for a moment, and keep the chat to itself.
    await expect.poll(() => Boolean(session) && Boolean(agent.isHeld?.(env, session))).toBe(false);
    const chat = chats.open({ agent, session, command, env });
    await chat.ready();
    return chat;
  };

  // What a command the agent runs in its shell prints. Moved into place, so it is never read half written.
  const runIn = async (chat, command) => {
    const output = `output${outputs++}`;
    await chat.type(`[[run ${command} > ${output}.part 2>&1; mv ${output}.part ${output}]] [[say ran]]`);
    return written(output);
  };

  const reviewOf = (opened) => reviewPage({ page, sandbox, pageId: opened.match(/\/p\/(p_[0-9a-f]+)\//)[1] });

  // The agent opens the page itself, which is what ties the page to its chat.
  const openPage = async (chat, name = 'pricing') => {
    writePage(name);
    // Another chat may have opened this page before: what it wrote must not be read as this one's.
    for (const file of [`${name}.opened`, `${name}.session`]) {
      fs.rmSync(inProject(file), { force: true });
    }
    const session = `printenv ${agent.sessionVariable} > ${name}.session`;
    await chat.type(`[[run fusen open ${name}.html > ${name}.opened && ${session}]] [[say ${name}-open]]`);
    const review = { session: await written(`${name}.session`), ...reviewOf(read(`${name}.opened`)) };
    await review.open();
    await expect(review.status).toHaveAccessibleName(`Agent is listening (${agent.label})`);
    return review;
  };

  // A command for the agent that ends only when the test says so, so nothing depends on how long anything takes.
  const hold = () => {
    const gate = inProject(`gate${gates++}`);
    return {
      // Agents show that they are working before the turn has got as far as running it.
      started: () => expect.poll(() => fs.existsSync(`${gate}.started`), { message: 'the command runs' }).toBe(true),
      // It also ends with the sandbox: the shell of a killed agent lives on. No `!`, which OpenCode can take for its
      // shell mode when it is typed.
      command: `touch ${gate}.started; while [ -d ${sandbox.project} ]; do test -f ${gate} && break; sleep 0.2; done`,
      release: () => fs.writeFileSync(gate, ''),
    };
  };

  // The model fails every call for a message with `directive`, however often the agent tries, until `end`.
  const outage = () => {
    const reason = `outage-${outages++}`;
    return { reason, directive: `[[fail ${reason}]]`, end: () => model.restored.add(reason) };
  };

  const headless = (prompt, session) => agent.headless(prompt, { session, env, cwd: sandbox.project });
  const isListeningOnceQuit = Boolean(agent.turnsSurviveClose) && !agent.quitEndsTheChat;

  return {
    sandbox,
    agent,
    statusOnceClosed: agent.turnsSurviveClose ? LISTENING : NOT_CONNECTED,
    isListeningOnceQuit,
    statusOnceQuit: isListeningOnceQuit ? LISTENING : NOT_CONNECTED,
    startChat,
    openPage,
    reviewOf,
    writePage,
    read,
    written,
    runIn,
    hold,
    outage,
    headless,
    handOvers: (body) => handOvers(model, body),
    modelWasTold: (text) => wasTold(model, text),
    // Without a hook on a failed model call, fusen never learns that the turn ended.
    reportsFailedTurns: !isOlder(version, agent.failedTurnsSince ?? version),
  };
}

async function keep(testInfo, name, text) {
  const file = testInfo.outputPath(name);
  fs.writeFileSync(file, text);
  await testInfo.attach(name, { path: file, contentType: 'text/plain' });
}

export const test = base.extend({
  agentName: ['', { option: true }],
  // Off for a machine where nobody has used fusen since it started: the agent's first command starts the server.
  serverRunning: [true, { option: true }],

  // Each in a fixture of its own, so what was started is stopped even when a later step fails.
  model: async ({ agentName }, use) => {
    const model = await startModel(AGENTS[agentName]);
    await use(model);
    await model.stop();
  },

  chats: async ({ agentName, sandbox }, use) => {
    const { chatsIn = terminalChats } = AGENTS[agentName];
    const chats = chatsIn(sandbox);
    await use(chats);
    await chats.closeAll();
  },

  world: async ({ agentName, serverRunning, page, sandbox, model, chats }, use, testInfo) => {
    const known = AGENTS[agentName];
    testInfo.skip(!known.program, 'the app isn’t installed');
    // Set up first: Hermes only starts, even to name its version, in a home it was set up in.
    const env = { ...sandbox.env, ...(await known.setUp(sandbox, model.url)) };
    const agent = { ...known, ...known.traits?.(env) };
    const { stdout, stderr } = await run(agent.program, ['--version'], { env });
    const [version] = `${stdout}${stderr}`.match(/\d+\.\d+\.\d+/);
    testInfo.annotations.push({ type: 'version', description: version });
    const isTooOld = isOlder(version, agent.oldest ?? version);
    testInfo.skip(isTooOld, `fusen needs ${agent.label} ${agent.oldest} or newer, and this is ${version}`);
    if (serverRunning) {
      await sandbox.serve();
    }

    await use(createWorld({ sandbox, agent, version, env, model, page, chats }));

    if (testInfo.status === testInfo.expectedStatus) {
      return;
    }
    for (const [index, log] of chats.logs().entries()) {
      await keep(testInfo, `chat-${index}.txt`, log);
    }
    await keep(testInfo, 'model.txt', transcript(model));
  },
});

export { expect } from '@playwright/test';
