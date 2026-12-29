// A folder of its own for one test: its own fusen on its own ports, a home, a project to work in and nothing of yours.
import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect } from '@playwright/test';

const run = promisify(execFile);
// FUSEN_BIN runs the cases against another build, such as the released one.
export const binary = process.env.FUSEN_BIN ?? fileURLToPath(new URL('../../dist/fusen', import.meta.url));

// A port nothing listens on. fusen, and most agents of their own accord, ask the internet for updates and more:
// everything but this machine is cut off.
const NOWHERE = 'http://127.0.0.1:9';

export const freePort = () =>
  new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

// Hands a command its input and closes it. One that reads none, such as `fusen stop`, may be gone before that, which is
// fine: how it ended says whether it worked.
const giveInput = ({ stdin }, input) => {
  stdin.on('error', (error) => {
    if (error.code !== 'EPIPE') {
      throw error;
    }
  });
  stdin.end(input);
};

export const isRunning = (pid) => spawnSync('ps', ['-p', String(pid)]).status === 0;

// Every process that was started inside this sandbox, however it detached itself: they all inherit FUSEN_HOME.
function processesIn(fusenHome) {
  const listed = execFileSync('ps', ['axeww', '-o', 'pid=,command='], { encoding: 'utf8', maxBuffer: 2 ** 26 });
  return listed
    .split('\n')
    .filter((line) => line.includes(`FUSEN_HOME=${fusenHome}`))
    .map((line) => line.trim().split(' ', 1)[0]);
}

export async function createSandbox() {
  // Under /tmp, not the system's temporary folder: a socket's path may only be about 100 characters long, and on a
  // Mac that folder alone takes half of them. Agents know their folder by its real path, and there /tmp is a link.
  const root = fs.realpathSync(fs.mkdtempSync('/tmp/fusen-agents-'));
  const folder = (name) => {
    const made = path.join(root, name);
    fs.mkdirSync(made, { recursive: true });
    return made;
  };
  const project = folder('project');
  // Not made here: on a machine where fusen never ran there is none.
  const fusenHome = path.join(root, 'fusen');
  const bin = folder('bin');
  // A copy, not a link, so every process of this sandbox's fusen can be told from all others by its path.
  const program = path.join(bin, 'fusen');
  fs.copyFileSync(binary, program, fs.constants.COPYFILE_FICLONE);
  const [port, guestPort, contentPort] = await Promise.all([freePort(), freePort(), freePort()]);
  // Built from nothing, so no setting of the agent session that runs the tests reaches the agent under test.
  const env = {
    PATH: `${bin}${path.delimiter}${process.env.PATH}`,
    // A home of its own. A fusen server updates every agent integration it finds under HOME when it is the `fusen`
    // on PATH, as this one is, so with your HOME it would point your own hooks at this folder.
    HOME: folder('home'),
    TERM: 'xterm-256color',
    LANG: 'en_US.UTF-8',
    FUSEN_HOME: fusenHome,
    FUSEN_PORT: String(port),
    FUSEN_GUEST_PORT: String(guestPort),
    FUSEN_CONTENT_PORT: String(contentPort),
    FUSEN_NO_BROWSER: '1',
    HTTP_PROXY: NOWHERE,
    HTTPS_PROXY: NOWHERE,
    NO_PROXY: '127.0.0.1,localhost',
  };
  // Never the blocking kind: `fusen stop` waits for the server to be gone, and only this process can reap it.
  // Agents give a hook its details as `input` and then close it. A hook waits for that end.
  const fusen = (args, extra = {}, input = '') => {
    const running = run(program, args, { cwd: project, env: { ...env, ...extra } });
    giveInput(running.child, input);
    return running;
  };
  // Another program of the sandbox, such as an agent's own settings command.
  const runProgram = (name, args, extra = {}) => run(name, args, { cwd: project, env: { ...env, ...extra } });
  // For a command that keeps running, such as a listener. `remove` ends it.
  const start = (args, input = '') => {
    const child = spawn(program, args, { cwd: project, env, stdio: ['pipe', 'ignore', 'pipe'] });
    giveInput(child, input);
    return child;
  };
  const api = async (route) => {
    const response = await fetch(`http://127.0.0.1:${port}${route}`);
    return response.json();
  };
  const serve = async () => {
    spawn(program, ['serve'], { env, cwd: project, stdio: 'ignore' }).unref();
    // Up as soon as anything answers on the port.
    await expect(() => fetch(`http://127.0.0.1:${port}/`)).toPass();
  };
  const hooksRunning = () => spawnSync('pgrep', ['-f', `${program} hook`], { encoding: 'utf8' }).stdout.trim();
  const serversRunning = () =>
    spawnSync('pgrep', ['-f', `${program} serve`], { encoding: 'utf8' })
      .stdout.split('\n')
      .filter(Boolean);
  // Whether a hook holds a connection to this fusen, as a listener does while it waits.
  const isListening = () => {
    const hooks = hooksRunning().replaceAll('\n', ',');
    const held = ['-a', '-p', hooks, `-iTCP:${port}`, '-sTCP:ESTABLISHED', '-t'];
    return hooks !== '' && spawnSync('lsof', held, { encoding: 'utf8' }).stdout !== '';
  };
  // For what an agent leaves outside the sandbox. It runs once the agent's processes are gone.
  const leftovers = [];
  const onRemove = (clean) => {
    leftovers.push(clean);
  };
  const remove = async () => {
    try {
      await fusen(['stop']);
    } finally {
      // Agents leave daemons and listeners behind on purpose. Here nobody comes back for them.
      const left = processesIn(fusenHome);
      if (left.length > 0) {
        spawnSync('kill', ['-9', ...left]);
      }
      for (const clean of leftovers) {
        clean();
      }
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    }
  };
  return {
    root,
    project,
    env,
    folder,
    fusen,
    run: runProgram,
    start,
    api,
    serve,
    hooksRunning,
    serversRunning,
    isListening,
    onRemove,
    remove,
  };
}
