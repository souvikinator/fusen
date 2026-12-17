import { html, render, useCallback, useEffect, useState } from '/_fusen/vendor/htm-preact.js';
import { request, SITE } from './api.js';
import { attachPage, mountPoint } from './host.js';
import { useTheme } from './hooks.js';
import { Icon, Logo, LOGO } from './icons.js';
import { PagesPalette } from './palette.js';

const REFRESH_MS = 10_000;

function useAllPages() {
  const [overview, setOverview] = useState(null);
  const [problem, setProblem] = useState('');
  const load = useCallback(async () => {
    try {
      setOverview(await request('GET', '/api/overview'));
      setProblem('');
    } catch (error) {
      setProblem(error.message);
    }
  }, []);
  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    const onFocus = () => void load();
    addEventListener('focus', onFocus);
    return () => {
      clearInterval(timer);
      removeEventListener('focus', onFocus);
    };
  }, [load]);
  return { overview, problem, reload: load };
}

const NoPages = () => html`
  <div class="blank">
    <div class="blank-lines" aria-hidden="true"><i /><i /><i /><i /><i /><i /><i /><i /><i /></div>
    <span class="blank-pin" aria-hidden="true">1</span>
    <div class="blank-note">
      <div class="blank-who"><${Logo} />fusen</div>
      <h1>No pages yet</h1>
      <p>Ask your agent to make you a page. It opens here.</p>
    </div>
  </div>
`;

function Pages({ overview, problem, reload }) {
  if (overview === null) {
    return problem && html`<p class="home-error" role="alert">${problem}</p>`;
  }
  if (overview.pages.length === 0) {
    return html`<${NoPages} />`;
  }
  return html`<${PagesPalette} isPage pages=${overview.pages} fusenVersion=${overview.update?.current ?? ''}
    onOpen=${(item) => location.assign(item.url)} onRemoved=${() => void reload()} />`;
}

function Home() {
  useTheme();
  const loaded = useAllPages();
  const docs = SITE && new URL('introduction/', SITE).href;
  return html`
    <div class="home">
      <div class="home-grid" />
      <svg class="home-mark" viewBox="0 0 1280 736" preserveAspectRatio="xMidYMin slice" aria-hidden="true">
        <path transform="translate(-150 -110) scale(38)" d=${LOGO} />
      </svg>
      <header class="home-top">
        <span class="home-brand"><${Logo} />fusen</span>
        ${docs && html`<a class="home-docs" href=${docs} target="_blank" rel="noopener">Docs<${Icon.external} /></a>`}
      </header>
      <main class="home-main"><${Pages} ...${loaded} /></main>
    </div>
  `;
}

attachPage();
render(html`<${Home} />`, mountPoint);
