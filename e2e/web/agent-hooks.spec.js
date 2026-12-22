// What the page says, and who gets a comment, when agent processes die, double up or are interrupted.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';
import { agentProcess } from '../lib/agent-processes.js';
import { isRunning } from '../lib/sandbox.js';
import { expect, test } from '../lib/web-fixtures.js';

const SESSION = 'web';
const CONNECTED = /^Agent is listening/;
const WORKING = /^Agent is working/;
const GONE = /^Agent isn’t connected/;

function report(site) {
  site.write('report.html', '<!doctype html><title>Report</title><p id="first">Latency went up.</p>');
  return site.open('report.html');
}

// An agent that ended a turn and now waits for comments. The turn ends only once the page shows working, so fusen has
// surely recorded it.
async function listening(review, sandbox) {
  const agent = agentProcess(sandbox, SESSION);
  const listener = agent.run('listen');
  await expect(review.status).toHaveAccessibleName(WORKING);
  agent.run('turn-ended');
  await expect(review.status).toHaveAccessibleName(CONNECTED);
  return { agent, listener };
}

const statusOf = async (review, body) => {
  const thread = await review.thread(body);
  return thread.status;
};

test('a killed agent stops listening, and its comment waits for the next one', async ({ site, sandbox }) => {
  const review = await report(site);
  const { agent, listener } = await listening(review, sandbox);
  expect(isRunning(listener.pid)).toBe(true);

  agent.kill();

  await expect.poll(() => isRunning(listener.pid), 'the waiting hook ends with its agent').toBe(false);
  await expect(review.status).toHaveAccessibleName(GONE);
  await review.leave('Did anyone hear that?');
  expect(await statusOf(review, 'Did anyone hear that?')).toBe('sent');
  const next = agentProcess(sandbox, SESSION).run('pending-comments');
  await expect.poll(() => next.stdout).toContain('Did anyone hear that?');
});

test('a hook that starts after its agent died leaves at once', async ({ site, sandbox }) => {
  const review = await report(site);
  const program = path.join(sandbox.root, 'bin', 'fusen');
  // The shell stands for the agent: it is gone before the hook starts, so the system has adopted the hook.
  const orphan = `(while kill -0 $$; do sleep 0.05; done 2>/dev/null; exec "$0" hook listen --agent claude --session ${SESSION}) &`;

  const agent = spawn('sh', ['-c', orphan, program], {
    env: sandbox.env,
    cwd: sandbox.project,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  // The output closes once nobody holds it any more, and that includes the hook.
  await once(agent, 'close');

  await expect(review.status).toHaveAccessibleName(GONE);
  expect(sandbox.hooksRunning()).toBe('');
});

test('a second process of the same chat neither takes the listener’s place nor its comments', async ({
  site,
  sandbox,
}) => {
  const review = await report(site);
  const holder = await listening(review, sandbox);
  const rival = agentProcess(sandbox, SESSION);

  const turnedAway = rival.run('listen');
  await expect.poll(() => turnedAway.code).toBe(0);
  expect([turnedAway.stdout, turnedAway.stderr]).toEqual(['', '']);
  const prompt = rival.run('pending-comments');
  await expect.poll(() => prompt.code).toBe(0);
  expect(prompt.stdout).toBe('');
  const ended = rival.run('turn-ended');
  await expect.poll(() => ended.code).toBe(0);
  await expect(review.status).toHaveAccessibleName(CONNECTED);
  expect(holder.listener.code).toBeUndefined();

  await review.leave('Which commit broke it?');

  await expect.poll(() => holder.listener.code).toBe(2);
  expect(holder.listener.stderr).toContain('Which commit broke it?');
  await expect.poll(() => statusOf(review, 'Which commit broke it?')).not.toBe('sent');
});

test('an agent that listens again replaces its own waiting hook', async ({ site, sandbox }) => {
  const review = await report(site);
  const { agent, listener } = await listening(review, sandbox);

  const second = agent.run('listen');
  await expect.poll(() => listener.code).toBe(0);
  await expect(review.status).toHaveAccessibleName(WORKING);
  agent.run('turn-ended');
  await expect(review.status).toHaveAccessibleName(CONNECTED);
  expect(second.code).toBeUndefined();

  await review.leave('Are you the new one?');

  await expect.poll(() => second.code).toBe(2);
  expect(second.stderr).toContain('Are you the new one?');
});

test('an agent interrupted on a comment stops saying it works on it', async ({ site, sandbox }) => {
  const review = await report(site);
  const { agent, listener } = await listening(review, sandbox);
  await review.leave('Start on this');
  await expect.poll(() => listener.code).toBe(2);
  await expect(review.status).toHaveAccessibleName(WORKING);

  agent.run('turn-ended');

  await expect(review.status).toHaveAccessibleName(GONE);
});
