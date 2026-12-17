import { SHADOW as SHADOW_CSS } from './styles.js';

const host = document.createElement('fusen-root');
host.style.cssText = 'all: initial; position: fixed; inset: 0; pointer-events: none; z-index: 1;';

const shadow = host.attachShadow({ mode: 'open' });
shadow.innerHTML = `<style>${SHADOW_CSS}</style><div class="ui"></div>`;

export const mountPoint = shadow.querySelector('.ui');

export function attachShell() {
  document.body.append(host);
}

export function attachPage() {
  host.style.cssText = 'all: initial; display: block; min-height: 100vh;';
  document.body.append(host);
}
