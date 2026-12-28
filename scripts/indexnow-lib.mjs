export const PUBLIC_KEY = 'de1a2afc45c7fdc268a8f4deef5bba63';
const ENTRY = /<url><loc>([^<]*)<\/loc>(?:<lastmod>([^<]*)<\/lastmod>)?/g;

function datesOf(sitemap) {
  const dates = new Map(sitemap.matchAll(ENTRY).map(([, url, date]) => [url, date]));
  if (dates.size === 0) {
    throw new Error('The sitemap lists no pages.');
  }
  return dates;
}

export function changedPages(before, after) {
  const old = datesOf(before);
  return [...datesOf(after)].filter(([url, date]) => !old.has(url) || old.get(url) !== date).map(([url]) => url);
}

export async function announce(urlList) {
  const { host } = new URL(urlList[0]);
  const response = await fetch('https://api.indexnow.org/indexnow', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ host, key: PUBLIC_KEY, urlList }),
  });
  if (!response.ok) {
    throw new Error(`IndexNow answered ${response.status}: ${await response.text()}`);
  }
}
