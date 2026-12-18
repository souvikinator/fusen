// node scripts/release-server.mjs [port] [release folder]
// FUSEN_UPDATE_URL=http://127.0.0.1:<port> fusen update
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pipeline } from 'node:stream';

const port = Number(process.argv[2] ?? 4800);
const folder = path.resolve(process.argv[3] ?? 'dist/release');
const NOT_FOUND = { status: 404, body: { message: 'Not Found' } };
const RELEASE = /^v(\d+)\.(\d+)\.(\d+)$/;

const numbersOf = (version) => RELEASE.exec(version).slice(1).map(Number);

function byVersion(left, right) {
  const [a, b] = [numbersOf(left), numbersOf(right)];
  const at = a.findIndex((number, index) => number !== b[index]);
  return at === -1 ? 0 : a[at] - b[at];
}

const releases = () =>
  fs
    .readdirSync(folder)
    .filter((name) => RELEASE.test(name))
    .toSorted(byVersion);

const filesOf = (version) => fs.readdirSync(path.join(folder, version));

function latest(base) {
  const version = releases().at(-1);
  if (version === undefined) {
    return NOT_FOUND;
  }
  const assets = filesOf(version).map((name) => ({
    name,
    browser_download_url: `${base}/download/${version}/${name}`,
  }));
  return { status: 200, body: { tag_name: version, assets } };
}

function sendFile(response, url) {
  const [version, name] = url.pathname.slice('/download/'.length).split('/', 2);
  if (!releases().includes(version) || !filesOf(version).includes(name)) {
    return send(response, NOT_FOUND);
  }
  response.writeHead(200, { 'Content-Type': 'application/octet-stream' });
  pipeline(fs.createReadStream(path.join(folder, version, name)), response, (error) => {
    if (error) {
      console.error(`download ${version}/${name} failed: ${error.message}`);
    }
  });
  return 200;
}

function send(response, { status, body }) {
  response.writeHead(status, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(body));
  return status;
}

function answer(request, response) {
  const base = `http://${request.headers.host}`;
  const url = new URL(request.url, base);
  const isGet = request.method === 'GET';
  if (isGet && url.pathname === '/releases/latest') {
    return send(response, latest(base));
  }
  if (isGet && url.pathname.startsWith('/download/')) {
    return sendFile(response, url);
  }
  return send(response, NOT_FOUND);
}

http
  .createServer((request, response) => {
    const status = answer(request, response);
    console.log(`${request.method} ${request.url} ${status}`);
  })
  .listen(port, '127.0.0.1', () => {
    console.log(`releases from ${folder} at http://127.0.0.1:${port}`);
  });
