// The page the sharing and deleting tests share around.
export const reportPage = ({ version = 'v1', end = 'The end.', style = '', extra = '' } = {}) =>
  `<!doctype html><title>Latency RCA</title><style>body{font:16px/1.6 system-ui;margin:40px}${style}</style>
<h1 id="title">Latency RCA ${version}</h1>
<p id="first">The p99 latency spiked after the deploy.</p>
<p id="second">The queue backed up for an hour.</p>
<p id="end">${end}</p>
${extra}`;

export const markedTags = (content) =>
  content.locator('[data-fusen-changed]').evaluateAll((found) => found.map((element) => element.tagName).join(','));
