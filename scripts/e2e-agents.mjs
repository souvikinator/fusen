import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { finisher, pageLink, waitFor } from './e2e-lib.mjs';

const isAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') {
      return false;
    }
    throw error;
  }
};

const AGENT_PROCESS = fileURLToPath(new URL('e2e-agent-process.mjs', import.meta.url));

// Stand-in agent processes: each is a real process that runs `fusen hook <event>` as its own child
// for every event it is told, so what the server sees is what a real agent's hooks make it see.
export function standInAgents({ bin, env, project, onFinish }) {
  const folder = fs.mkdtempSync(path.join(project, 'agents-'));
  let count = 0;

  const read = (dir, name, n) => {
    const file = path.join(dir, `${name}.${n}`);
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined;
  };

  return function agent(session) {
    count += 1;
    const dir = path.join(folder, `agent-${count}`);
    fs.mkdirSync(dir);
    const input = path.join(dir, 'input.json');
    fs.writeFileSync(input, JSON.stringify({ session_id: session }));
    const proc = spawn(process.execPath, [AGENT_PROCESS, bin, input, dir], {
      env,
      cwd: project,
      stdio: ['pipe', 'ignore', 'inherit'],
    });
    onFinish(() => {
      proc.kill('SIGKILL');
      const pidFiles = fs.readdirSync(dir).filter((name) => name.startsWith('pid.'));
      for (const file of pidFiles) {
        const pid = Number(fs.readFileSync(path.join(dir, file), 'utf8'));
        if (isAlive(pid)) {
          process.kill(pid, 'SIGKILL');
        }
      }
    });
    let n = 0;
    const run = (event) => {
      n += 1;
      proc.stdin.write(`${event}\n`);
      const at = n;
      return {
        pid: () => Number(read(dir, 'pid', at)),
        code: () => {
          const code = read(dir, 'code', at);
          return code === undefined ? undefined : Number(code);
        },
        stderr: () => read(dir, 'err', at),
        stdout: () => read(dir, 'out', at),
      };
    };
    return { run, kill: () => proc.kill('SIGKILL') };
  };
}

export async function agents({ check, fusen, api, project, env, bin, port }) {
  const { onFinish, finish } = finisher();
  const agent = standInAgents({ bin, env, project, onFinish });

  function review(session) {
    const file = `${session}.html`;
    fs.writeFileSync(path.join(project, file), `<!doctype html><title>${session}</title><p>Agent test page.</p>`);
    const opened = fusen('open', file, '--session', session, '--title', session);
    const id = opened.match(pageLink(port))[0].match(/p_[0-9a-f]+/)[0];
    const ask = async (body) => {
      const response = await fetch(`http://127.0.0.1:${port}/api/pages/${id}/comments`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-fusen': '1' },
        body: JSON.stringify({ body, ask: true }),
      });
      const { comment } = await response.json();
      return comment;
    };
    const state = async () => {
      const { agent: present } = await api(`/api/pages/${id}`);
      return present.state;
    };
    const status = async (comment) => {
      const { threads } = await api(`/api/pages/${id}`);
      return threads.find((thread) => thread.id === comment.id)?.status;
    };
    return { ask, state, status };
  }

  // An agent that listens between turns. The turn ends only once the page shows working, so the
  // server has surely recorded it, and the page is seen listening before the caller goes on.
  async function listening(page, session) {
    const proc = agent(session);
    const listener = proc.run('listen');
    await waitFor(async () => (await page.state()) === 'working');
    proc.run('turn-ended');
    await waitFor(async () => (await page.state()) === 'listening');
    return { proc, listener };
  }

  async function killedAgent() {
    const page = review('e2e-agents-killed');
    const doomed = await listening(page, 'e2e-agents-killed');
    check('a page shows listening while an agent waits for comments', (await page.state()) === 'listening');
    const hookPid = doomed.listener.pid();
    doomed.proc.kill();
    check('when the agent process is killed, its waiting hook exits too', await waitFor(() => !isAlive(hookPid)));
    check('and the page stops saying listening', await waitFor(async () => (await page.state()) !== 'listening'));
    const comment = await page.ask('Did anyone hear that?');
    await waitFor(() => page.status(comment));
    check(
      'a comment posted after that stays unsent: nobody was there to take it',
      (await page.status(comment)) === 'sent',
    );
    const next = agent('e2e-agents-killed').run('pending-comments');
    check(
      'it goes out with the next message from a live agent',
      await waitFor(() => next.stdout()?.includes('Did anyone hear that?')),
      next.stdout(),
    );
  }

  async function secondProcess() {
    const page = review('e2e-agents-two');
    const holder = await listening(page, 'e2e-agents-two');
    const rival = agent('e2e-agents-two');
    const turned = rival.run('listen');
    check(
      'a second agent process cannot take the listening seat: its hook exits at once, silent',
      await waitFor(() => turned.code() === 0),
    );
    check('it says nothing', turned.stdout() === '' && turned.stderr() === '');
    const prompt = rival.run('pending-comments');
    check(
      'its pending-comments hook adds nothing either',
      (await waitFor(() => prompt.code() === 0)) && prompt.stdout() === '',
    );
    const ended = rival.run('turn-ended');
    await waitFor(() => ended.code() === 0);
    check(
      'the first agent is still listening',
      holder.listener.code() === undefined && (await waitFor(async () => (await page.state()) === 'listening')),
    );
    const comment = await page.ask('Which commit broke it?');
    check('a comment goes to the first agent, which wakes with it', await waitFor(() => holder.listener.code() === 2));
    check('and it gets the comment text', holder.listener.stderr().includes('Which commit broke it?'));
    check(
      'the thread is delivered',
      await waitFor(async () => (await page.status(comment)) !== 'sent'),
      await page.status(comment),
    );
  }

  async function sameAgentListensAgain() {
    const page = review('e2e-agents-again');
    const { proc, listener: first } = await listening(page, 'e2e-agents-again');
    const second = proc.run('listen');
    check(
      'an agent that listens again replaces its own waiter: the first hook exits',
      await waitFor(() => first.code() === 0),
    );
    await waitFor(async () => (await page.state()) === 'working');
    proc.run('turn-ended');
    check(
      'the second keeps listening',
      (await waitFor(async () => (await page.state()) === 'listening')) && second.code() === undefined,
    );
    await page.ask('Are you the new one?');
    check('a comment goes to the second', await waitFor(() => second.code() === 2));
    check('with its text', second.stderr().includes('Are you the new one?'));
  }

  async function interrupted() {
    const page = review('e2e-agents-interrupt');
    const { proc, listener } = await listening(page, 'e2e-agents-interrupt');
    await page.ask('Start on this');
    await waitFor(() => listener.code() === 2);
    check(
      'after taking a comment, the page shows the agent working',
      await waitFor(async () => (await page.state()) === 'working'),
    );
    proc.run('turn-ended');
    check(
      'when the user interrupts the agent, the page stops saying working',
      await waitFor(async () => (await page.state()) === 'offline'),
      await page.state(),
    );
  }

  try {
    await killedAgent();
    await secondProcess();
    await sameAgentListensAgain();
    await interrupted();
  } finally {
    finish();
  }
}
