import { html, render, useEffect } from '/_fusen/vendor/htm-preact.js';
import { SITE } from './api.js';
import { Text } from './components.js';
import { attachPage, mountPoint } from './host.js';
import { useOverview, useTheme } from './hooks.js';
import { Icon, Logo, LOGO } from './icons.js';
import { PagesPalette } from './palette.js';

const REFRESH_MS = 10_000;

function useHomeOverview() {
  const loaded = useOverview();
  const { reload } = loaded;
  useEffect(() => {
    void reload();
    const timer = setInterval(() => void reload(), REFRESH_MS);
    const onFocus = () => void reload();
    addEventListener('focus', onFocus);
    return () => {
      clearInterval(timer);
      removeEventListener('focus', onFocus);
    };
  }, [reload]);
  return loaded;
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

const LOST = 'fusen isn’t running. Run `fusen open` to start it again.';

// Why the list can't be loaded: nothing while it can.
const LostLine = ({ problem, isLost }) =>
  problem &&
  html`<p class="home-lost" role="alert"><span class="pdot stuck" /><span><${Text} text=${isLost ? LOST : problem} /></span></p>`;

// A list that can't be loaded again stays as it was when fusen last answered, with the reason above it.
function Pages({ overview, problem, isLost, reload }) {
  const lost = html`<${LostLine} problem=${problem} isLost=${isLost} />`;
  if (overview === null) {
    return lost;
  }
  if (overview.pages.length === 0) {
    return html`${lost}<${NoPages} />`;
  }
  return html`${lost}<${PagesPalette} isPage overview=${overview}
    onOpen=${(item) => location.assign(item.url)} onRemoved=${() => void reload()} />`;
}

function Home() {
  useTheme();
  const loaded = useHomeOverview();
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
