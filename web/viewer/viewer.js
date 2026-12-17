const GIST_ID = /^[\da-f]{8,64}$/i;
const SANDBOX = 'allow-scripts allow-popups allow-popups-to-escape-sandbox allow-forms allow-modals';

const message = document.querySelector('#message');

function show(text) {
  message.textContent = text;
}

function pickFile(files) {
  const html = Object.values(files).filter((file) => /\.html?$/i.test(file.filename));
  return html.find((file) => file.filename.toLowerCase() === 'index.html') ?? html[0];
}

async function fetchJson(url) {
  const response = await fetch(url, { headers: { accept: 'application/vnd.github+json' } });
  if (response.status === 404) {
    throw new Error('This gist does not exist, or was deleted.');
  }
  const isRateLimited =
    response.status === 429 || (response.status === 403 && response.headers.get('x-ratelimit-remaining') === '0');
  if (isRateLimited) {
    throw new Error('GitHub is rate limiting this network. Try again in a while.');
  }
  if (!response.ok) {
    throw new Error(`GitHub answered ${response.status}.`);
  }
  return response.json();
}

async function contentOf(file) {
  if (!file.truncated) {
    return file.content;
  }
  const response = await fetch(file.raw_url);
  if (!response.ok) {
    throw new Error(`Could not load the page (${response.status}).`);
  }
  return response.text();
}

async function pageOf(id) {
  const gist = await fetchJson(`https://api.github.com/gists/${id}`);
  const file = pickFile(gist.files);
  if (!file) {
    throw new Error('This gist has no HTML page in it.');
  }
  const content = await contentOf(file);
  return { title: gist.description?.replace(/^fusen: /, '') || file.filename, filename: file.filename, content };
}

async function main() {
  const id = location.search.slice(1).split('&', 1)[0];
  if (!GIST_ID.test(id)) {
    show('This link has no gist in it. Ask whoever shared it for the full link.');
    return;
  }
  let page;
  try {
    page = await pageOf(id);
  } catch (error) {
    show(error.message);
    return;
  }
  const frame = document.createElement('iframe');
  frame.sandbox = SANDBOX;
  frame.title = page.filename;
  frame.srcdoc = page.content;
  document.title = page.title;
  message.replaceWith(frame);
}

await main();
