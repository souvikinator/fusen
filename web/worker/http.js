import { DARK, declarations, LIGHT } from '../overlay/tokens.js';
import { HttpError } from './rules.js';

const COOKIE = 'fusen_guest';
const COOKIE_AGE = 365 * 24 * 3600;

export const TOKEN = /^[\w-]{20,}$/;

const NOTICE_STYLE =
  `:root { color-scheme: light dark; ${declarations(LIGHT)} }` +
  `@media (prefers-color-scheme: dark) { :root { ${declarations(DARK)} } }` +
  `body { font: 16px/1.5 system-ui; max-width: 520px; margin: 15vh auto; padding: 0 20px; background: var(--card); color: var(--ink); }` +
  `button { font: inherit; padding: 8px 16px; border: 0; border-radius: 6px; background: var(--red-strong); color: #fff; cursor: pointer; }` +
  `button:hover { background: var(--red-strong-hover); }`;

const noticePage = (body) =>
  `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>fusen</title>` +
  `<link rel="icon" href="/favicon.svg"><style>${NOTICE_STYLE}</style><body>${body}`;

export const cookieHeader = (cookie) =>
  `${COOKIE}=${cookie}; Path=/s/; Max-Age=${COOKIE_AGE}; HttpOnly; Secure; SameSite=Lax`;

export function cookieOf(request) {
  const cookies = (request.headers.get('cookie') ?? '').split(/;\s*/);
  const mine = cookies.find((cookie) => cookie.startsWith(`${COOKIE}=`));
  return mine ? mine.slice(COOKIE.length + 1) : '';
}

export function json(status, body) {
  return Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
}

export function routeOf(request, path, withId, placeholder) {
  const method = request.method === 'HEAD' ? 'GET' : request.method;
  const match = withId.exec(path);
  return match
    ? { name: `${method} ${placeholder}${match[2] ?? ''}`, id: match[1] }
    : { name: `${method} ${path}`, id: '' };
}

export function isSocket(request) {
  return request.headers.get('upgrade') === 'websocket';
}

const isApi = (path) => path === '/api' || path.startsWith('/api/');

const EXPIRED = { heading: 'This link has expired', line: 'Ask whoever shared it for a new one.' };
const BROKEN = { heading: "This link doesn't work", line: 'Ask whoever shared it for a new one.' };

const escaped = (text) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;');

export function refusal(error, path, notice) {
  if (isApi(path)) {
    return json(error.status, { error: error.message, code: error.code });
  }
  const { heading, line } = error.status === 410 ? EXPIRED : BROKEN;
  const page = notice.replaceAll('{{heading}}', () => escaped(heading)).replaceAll('{{line}}', () => escaped(line));
  return new Response(page, {
    status: error.status,
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
  });
}

export function refuseForeign(request, url, path) {
  const origin = request.headers.get('origin');
  const site = request.headers.get('sec-fetch-site');
  const isForeign = (origin && origin !== url.origin) || (site && !['same-origin', 'none'].includes(site));
  if (isForeign && isApi(path)) {
    throw new HttpError(403, 'cross-site request');
  }
  if (!['GET', 'HEAD'].includes(request.method) && request.headers.get('x-fusen') !== '1') {
    throw new HttpError(403, 'missing x-fusen header');
  }
}

export function keepPrivate(response) {
  if (response.webSocket) {
    return response;
  }
  const headers = new Headers(response.headers);
  headers.set('referrer-policy', 'no-referrer');
  headers.set('x-robots-tag', 'noindex, nofollow');
  headers.set('x-content-type-options', 'nosniff');
  return new Response(response.body, { status: response.status, headers });
}

export function phonePage() {
  const script = `
    const status = document.querySelector('p');
    document.querySelector('button').onclick = async () => {
      const code = new URLSearchParams(location.search).get('phone');
      let response;
      try {
        response = await fetch('api/phone', {
          method: 'POST',
          headers: { 'x-fusen': '1', 'content-type': 'application/json' },
          body: JSON.stringify({ code }),
        });
      } catch {
        status.textContent = "Couldn't reach the page. Check your connection and tap again.";
        return;
      }
      if (response.ok) {
        location.replace('./');
        return;
      }
      const isJson = (response.headers.get('content-type') ?? '').includes('application/json');
      const answer = isJson ? await response.json() : {};
      status.textContent = answer.error ?? 'The page answered ' + response.status + '. Tap to try again.';
    };`;
  return new Response(
    noticePage(
      `<p>Open this page as its owner on this device?</p><button>Open as owner</button><script>${script}</script>`,
    ),
    { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } },
  );
}

function isPageMeta(meta) {
  return (
    typeof meta === 'object' &&
    meta !== null &&
    TOKEN.test(meta.token) &&
    Number.isSafeInteger(meta.version) &&
    Array.isArray(meta.threads) &&
    typeof meta.places === 'object' &&
    meta.places !== null &&
    typeof meta.source === 'string' &&
    typeof meta.fileCheck === 'string' &&
    [meta.title, meta.publishedAt, meta.shellPolicy, meta.contentPolicy].every((value) => typeof value === 'string')
  );
}

export function pageMeta(part) {
  let meta;
  try {
    meta = JSON.parse(part);
  } catch (error) {
    throw new HttpError(400, 'bad page', { cause: error });
  }
  if (!isPageMeta(meta)) {
    throw new HttpError(400, 'bad page');
  }
  return meta;
}

export function expiryOf(value) {
  if (value === undefined || value === null) {
    return null;
  }
  const at = typeof value === 'string' ? Date.parse(value) : NaN;
  if (Number.isNaN(at)) {
    throw new HttpError(400, 'bad expiry');
  }
  return at;
}

export async function readForm(request) {
  try {
    return await request.formData();
  } catch (error) {
    throw new HttpError(400, 'expected a multipart form', { cause: error });
  }
}

export async function filePart(form, name) {
  const part = form.get(name);
  if (!(part instanceof Blob)) {
    throw new HttpError(400, `${name} is missing`);
  }
  return new Uint8Array(await part.arrayBuffer());
}
