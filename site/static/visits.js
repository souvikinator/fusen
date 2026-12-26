// The one place that decides whether a visit to this website is counted. The pages hold Google's tag and the question
// as inert templates (site/layouts/partials/visits.html), so nothing is asked of Google until this script says so.

const SAVED_AS = 'fusen-count-visits';

// Where people are asked first: the EEA, its French and Finnish regions that have a code of their own, the UK and
// Switzerland. XX and T1 are Cloudflare's codes for an address it can't place and for Tor.
const EEA = 'AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE IS LI NO';
const EEA_REGIONS = 'AX GF GP MF MQ RE YT';
const ASK_FIRST = new Set(`${EEA} ${EEA_REGIONS} GB CH XX T1`.split(' '));

// Cloudflare serves the site and answers this address itself, with a `name=value` line for each thing it knows about
// the visitor. Anywhere else, or offline, the country stays unknown.
async function findCountry() {
  try {
    const response = await fetch('/cdn-cgi/trace');
    const text = response.ok ? await response.text() : '';
    const country = text.split('\n').find((line) => line.startsWith('loc='));
    return country ? country.slice('loc='.length) : 'XX';
  } catch {
    return 'XX';
  }
}

// Google keeps its cookies on the site's domain, or on the host alone where a domain can't have any, like localhost.
async function removeCookies() {
  const cookies = await cookieStore.getAll();
  const names = cookies.map(({ name }) => name).filter((name) => name === '_ga' || name.startsWith('_ga_'));
  await Promise.all(
    names.flatMap((name) => [cookieStore.delete(name), cookieStore.delete({ name, domain: location.hostname })]),
  );
}

const tag = document.querySelector('#google-tag');
const box = document.querySelector('#count-visits'); // on the privacy page only
const page = { isTagIn: false, isCounted: false, notice: null };

async function count(isCounted) {
  page.isCounted = isCounted;
  globalThis[`ga-disable-${tag.dataset.id}`] = !isCounted; // Google's own switch, for a tag that is already running
  if (isCounted && !page.isTagIn) {
    page.isTagIn = true;
    document.head.append(tag.content.cloneNode(true));
  }
  if (box) {
    box.checked = isCounted;
    box.closest('[hidden]')?.removeAttribute('hidden');
  }
  if (!isCounted) {
    await removeCookies();
  }
}

function answer(isCounted) {
  localStorage.setItem(SAVED_AS, isCounted ? 'yes' : 'no');
  page.notice?.remove();
  return count(isCounted);
}

function ask() {
  page.notice = document.querySelector('#visit-notice').content.firstElementChild.cloneNode(true);
  for (const button of page.notice.querySelectorAll('button')) {
    button.addEventListener('click', () => void answer(button.value === 'yes'));
  }
  document.body.prepend(page.notice); // first, so the keyboard reaches it without going through the whole page
}

// The home page says what the visitor did, like copying the install command. It is passed on only for a counted visit.
document.addEventListener('visitor-did', ({ detail }) => {
  if (page.isCounted) {
    globalThis.gtag('event', detail);
  }
});

async function start() {
  box?.addEventListener('change', () => void answer(box.checked));
  if (navigator.doNotTrack === '1') {
    box?.setAttribute('disabled', '');
    await count(false);
    return;
  }
  const saved = localStorage.getItem(SAVED_AS);
  if (saved) {
    await count(saved === 'yes');
    return;
  }
  const isAskedFirst = ASK_FIRST.has(await findCountry());
  if (isAskedFirst) {
    ask();
  }
  await count(!isAskedFirst);
}

await start();
