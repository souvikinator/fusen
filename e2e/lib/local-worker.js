// fusen's Cloudflare Worker, the code in web/worker, run on this machine by `wrangler dev`: no account and nothing
// deployed. A sandbox's fusen is connected to it through the two files `fusen connect cloudflare` would have written.
import { expect } from '@playwright/test';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { binary, freePort } from './sandbox.js';
import { test as sharing } from './share-fixtures.js';

const WEB = fileURLToPath(new URL('../../web/', import.meta.url));
const STARTS_WITHIN = 180_000;

// What `fusen connect cloudflare` deploys (makeBundle in internal/cloudflare/deploy.go), with the Worker's sources
// bundled by wrangler where they are.
function writeProject(folder, { secret, version }) {
  const assets = path.join(folder, 'public', '_fusen');
  for (const [from, to] of [
    ['overlay', assets],
    ['vendor', path.join(assets, 'vendor')],
  ]) {
    fs.mkdirSync(to, { recursive: true });
    const scripts = fs.readdirSync(path.join(WEB, from)).filter((name) => name.endsWith('.js'));
    for (const file of scripts) {
      fs.copyFileSync(path.join(WEB, from, file), path.join(to, file));
    }
  }
  fs.copyFileSync(path.join(WEB, 'logo.svg'), path.join(folder, 'public', 'favicon.svg'));
  fs.writeFileSync(
    path.join(folder, 'public', '_headers'),
    '/_fusen/*\n  Access-Control-Allow-Origin: *\n  X-Content-Type-Options: nosniff\n  Cache-Control: no-cache\n',
  );
  const settings = {
    name: 'fusen-e2e',
    main: path.join(WEB, 'worker', 'index.js'),
    compatibility_date: '2025-09-01',
    assets: { directory: 'public' },
    durable_objects: { bindings: [{ name: 'PAGES', class_name: 'Pages' }] },
    migrations: [{ tag: 'v1', new_sqlite_classes: ['Pages'] }],
    vars: { FUSEN_VERSION: version },
  };
  fs.writeFileSync(path.join(folder, 'wrangler.json'), JSON.stringify(settings));
  fs.writeFileSync(path.join(folder, '.dev.vars'), `OWNER_SECRET=${secret}\n`);
}

async function runWorker(version) {
  const folder = fs.realpathSync(fs.mkdtempSync('/tmp/fusen-agents-wrangler-'));
  const secret = randomBytes(24).toString('hex');
  writeProject(folder, { secret, version });
  const [port, inspectorPort] = await Promise.all([freePort(), freePort()]);
  const args = ['--prefer-offline', '--yes', 'wrangler@4', 'dev', '--ip', '127.0.0.1', '--port', String(port)];
  // A home of its own, so wrangler never sees your login. Only npm's cache is shared.
  const env = {
    PATH: process.env.PATH,
    HOME: folder,
    npm_config_cache: path.join(os.homedir(), '.npm'),
    CI: '1',
    WRANGLER_SEND_METRICS: 'false',
    CLOUDFLARE_CF_FETCH_ENABLED: 'false',
  };
  const wrangler = spawn('npx', [...args, '--inspector-port', String(inspectorPort)], {
    cwd: folder,
    env,
    // A group of its own, so that stopping it stops workerd and everything else npx started.
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const log = [];
  for (const output of [wrangler.stdout, wrangler.stderr]) {
    output.on('data', (chunk) => {
      log.push(String(chunk));
    });
  }
  const closed = once(wrangler, 'close');
  const url = `http://127.0.0.1:${port}`;
  const ready = () =>
    expect(async () => {
      const response = await fetch(`${url}/favicon.svg`);
      expect(response.status, log.join('')).toBe(200);
    }).toPass({ timeout: STARTS_WITHIN });
  const stop = async () => {
    if (wrangler.exitCode === null) {
      process.kill(-wrangler.pid, 'SIGTERM');
    }
    await closed;
    fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
    expect(log.join(''), 'the Worker threw').not.toContain('Uncaught');
  };
  return { url, secret, ready, stop };
}

// A door in front of the Worker. While it is shut nothing gets through, like a network that is down. fusen calls a Worker
// lost only when the Worker answers that it doesn't know fusen, so a shut door never looks like that.
async function hangDoor(worker) {
  const { hostname, port } = new URL(worker);
  const callers = new Set();
  let isShut = false;
  const server = net.createServer((caller) => {
    if (isShut) {
      caller.destroy();
      return;
    }
    callers.add(caller);
    // Ending early is no failure here: it is what shutting the door does, and what a page does when it closes.
    pipeline(caller, net.connect(Number(port), hostname), caller, () => callers.delete(caller));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const shut = () => {
    isShut = true;
    for (const caller of callers) {
      caller.destroy();
    }
  };
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    shut,
    open: () => {
      isShut = false;
    },
    remove: async () => {
      shut();
      server.close();
      await once(server, 'close');
    },
  };
}

function connect({ sandbox, url, secret }) {
  const connection = path.join(sandbox.env.FUSEN_HOME, 'cloudflare');
  fs.writeFileSync(`${connection}.secret`, `${secret}\n`, { mode: 0o600 });
  fs.writeFileSync(`${connection}.json`, JSON.stringify({ name: 'fusen-e2e', url }), { mode: 0o600 });
}

export const test = sharing.extend({
  // One for all the tests of a worker process: it takes a while to start, and it keeps pages apart by their ids.
  localWorker: [
    async ({ browserName: _browserName }, use) => {
      const [, version] = execFileSync(binary, ['version'], { encoding: 'utf8' }).trim().split(' ', 2);
      const worker = await runWorker(version);
      try {
        await worker.ready();
        await use(worker);
      } finally {
        await worker.stop();
      }
    },
    { scope: 'worker', timeout: STARTS_WITHIN },
  ],

  // This test's fusen, connected to that Worker. `owner` calls the Worker the way fusen does.
  cloud: async ({ localWorker, sandbox }, use) => {
    const { url, secret } = localWorker;
    connect({ sandbox, url, secret });
    const owner = (method, route, body) =>
      fetch(`${url}/_owner${route}`, {
        method,
        headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    await use({ url, owner });
  },

  // This test's fusen, connected to that Worker through a door the test can shut.
  door: async ({ localWorker, sandbox }, use) => {
    const door = await hangDoor(localWorker.url);
    connect({ sandbox, url: door.url, secret: localWorker.secret });
    try {
      await use(door);
    } finally {
      await door.remove();
    }
  },
});

export { expect } from '@playwright/test';
