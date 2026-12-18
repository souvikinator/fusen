import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { finisher, pageLink, waitFor } from './e2e-lib.mjs';

// Starts each hook in turn as a child of one shell, the way an agent starts its hooks.
// The shell stays the parent, so killing it orphans a running hook like a crashed agent does.
const AGENT_SCRIPT = `
bin=$1; input=$2; dir=$3; shift 3
n=0
for event; do
  n=$((n+1))
  "$bin" hook "$event" --agent claude < "$input" > "$dir/out.$n" 2> "$dir/err.$n" &
  echo $! > "$dir/pid.$n"
  sleep 1
done
n=1
while [ -f "$dir/pid.$n" ]; do
  wait "$(cat "$dir/pid.$n")"
  echo $? > "$dir/code.$n"
  n=$((n+1))
done
`;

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

export async function agents({ check, fusen, api, project, env, bin, port }) {
  const { onFinish, finish } = finisher();
  const folder = fs.mkdtempSync(path.join(project, 'agents-'));
  let count = 0;

  const read = (dir, name, n) => {
    const file = path.join(dir, `${name}.${n}`);
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined;
  };

  // A real process that runs `fusen hook <event>` for each event as its child.
  function agent(session, events) {
    count += 1;
    const dir = path.join(folder, `agent-${count}`);
    fs.mkdirSync(dir);
    const input = path.join(dir, 'input.json');
    fs.writeFileSync(input, JSON.stringify({ session_id: session, cwd: project }));
    const shell = spawn('sh', ['-c', AGENT_SCRIPT, 'sh', bin, input, dir, ...events], {
      env,
      cwd: project,
      stdio: 'ignore',
    });
    onFinish(() => {
      shell.kill('SIGKILL');
      const pidFiles = fs.readdirSync(dir).filter((name) => name.startsWith('pid.'));
      for (const file of pidFiles) {
        const pid = Number(fs.readFileSync(path.join(dir, file), 'utf8'));
        if (isAlive(pid)) {
          process.kill(pid, 'SIGKILL');
        }
      }
    });
    const hook = (n) => ({
      pid: () => Number(read(dir, 'pid', n)),
      code: () => {
        const code = read(dir, 'code', n);
        return code === undefined ? undefined : Number(code);
      },
      stderr: () => read(dir, 'err', n),
      stdout: () => read(dir, 'out', n),
    });
    return { kill: () => shell.kill('SIGKILL'), hook };
  }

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

  async function killedAgent() {
    const page = review('e2e-agents-killed');
    const doomed = agent('e2e-agents-killed', ['stop']);
    check(
      'a page shows listening while an agent waits for comments',
      await waitFor(async () => (await page.state()) === 'listening'),
    );
    const hookPid = await waitFor(() => doomed.hook(1).pid());
    doomed.kill();
    check('when the agent process is killed, its waiting hook exits too', await waitFor(() => !isAlive(hookPid)));
    check('and the page stops saying listening', await waitFor(async () => (await page.state()) !== 'listening'));
    const comment = await page.ask('Did anyone hear that?');
    await waitFor(() => page.status(comment));
    check(
      'a comment posted after that stays unsent: nobody was there to take it',
      (await page.status(comment)) === 'sent',
    );
    const next = agent('e2e-agents-killed', ['prompt']);
    check(
      'it goes out with the next message from a live agent',
      await waitFor(() => next.hook(1).stdout()?.includes('Did anyone hear that?')),
      next.hook(1).stdout(),
    );
  }

  async function secondProcess() {
    const page = review('e2e-agents-two');
    const holder = agent('e2e-agents-two', ['stop']);
    await waitFor(async () => (await page.state()) === 'listening');
    const rival = agent('e2e-agents-two', ['stop', 'prompt']);
    check(
      'a second agent process cannot take the listening seat: its hook exits at once, silent',
      await waitFor(() => rival.hook(1).code() === 0),
    );
    check('it says nothing', rival.hook(1).stdout() === '' && rival.hook(1).stderr() === '');
    check(
      'its prompt hook adds nothing either',
      (await waitFor(() => rival.hook(2).code() === 0)) && rival.hook(2).stdout() === '',
    );
    check(
      'the first agent is still listening',
      holder.hook(1).code() === undefined && (await page.state()) === 'listening',
    );
    const comment = await page.ask('Which commit broke it?');
    check('a comment goes to the first agent, which wakes with it', await waitFor(() => holder.hook(1).code() === 2));
    check('and it gets the comment text', holder.hook(1).stderr().includes('Which commit broke it?'));
    check(
      'the thread is delivered',
      await waitFor(async () => (await page.status(comment)) !== 'sent'),
      await page.status(comment),
    );
  }

  async function sameAgentListensAgain() {
    const page = review('e2e-agents-again');
    const same = agent('e2e-agents-again', ['stop', 'stop']);
    check(
      'an agent that listens again replaces its own waiter: the first hook exits',
      await waitFor(() => same.hook(1).code() === 0),
    );
    check('the second keeps listening', same.hook(2).code() === undefined && (await page.state()) === 'listening');
    await page.ask('Are you the new one?');
    check('a comment goes to the second', await waitFor(() => same.hook(2).code() === 2));
    check('with its text', same.hook(2).stderr().includes('Are you the new one?'));
  }

  async function interrupted() {
    const page = review('e2e-agents-interrupt');
    const listener = agent('e2e-agents-interrupt', ['stop']);
    await waitFor(async () => (await page.state()) === 'listening');
    await page.ask('Start on this');
    await waitFor(() => listener.hook(1).code() === 2);
    check(
      'after taking a comment, the page shows the agent working',
      await waitFor(async () => (await page.state()) === 'working'),
    );
    agent('e2e-agents-interrupt', ['interrupt']);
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
