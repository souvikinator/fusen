import { html, useLayoutEffect, useState } from '/_fusen/vendor/htm-preact.js';
import { ReviewDemo } from './review.js';
import { SharePanelStage } from './share.js';

function useFrame(frames, isPlaying) {
  const [frame, setFrame] = useState(frames[0]);
  useLayoutEffect(() => {
    setFrame(frames[0]);
    const later = isPlaying ? frames.slice(1) : [];
    const timers = later.map((next) => setTimeout(() => setFrame(next), next.at));
    return () => {
      for (const timer of timers) {
        clearTimeout(timer);
      }
    };
  }, [frames, isPlaying]);
  return frame;
}

const AgentLine = ({ say, children }) => html`
  <div class="agent-line"><span class="agent-name">claude</span><i class="agent-dot" /><span class="said">${say}</span>${children}</div>
`;

const Browser = ({ page }) => html`
  <div class="browser">
    <div class="browser-bar"><i /><i /><i /><span>checkout-rca.html</span></div>
    <div class="browser-page"><${ReviewDemo} layout="desk" state=${page} /></div>
  </div>
`;

const Handset = ({ page }) => html`
  <div class="handset"><div class="handset-screen"><${ReviewDemo} layout="phone" state=${page} /></div></div>
`;

export function Stage({ scenes, index }) {
  const scene = scenes[index];
  const { say, page } = useFrame(scene.frames, true);
  return html`
    <div class="stage-art">
      <div class="stage-screen">
        <div class="stage-zoom">
          ${scene.device === 'phone' ? html`<${Handset} key="phone" page=${page} />` : html`<${Browser} key="desk" page=${page} />`}
        </div>
      </div>
      <${AgentLine} say=${say}>
        <span class="ticks">${scenes.map((other, at) => html`<i key=${other.key} class=${at <= index ? 'on' : ''} />`)}</span>
      </${AgentLine}>
    </div>
  `;
}

export function SmallStage({ scene, isPlaying }) {
  const { say, page } = useFrame(scene.frames, isPlaying);
  return html`
    ${page.isSharing ? html`<${SharePanelStage} />` : html`<div class="small-screen"><${ReviewDemo} layout="phone" state=${page} /></div>`}
    <${AgentLine} say=${say} />
  `;
}
