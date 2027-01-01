import { DARK, declarations, LIGHT } from './tokens.js';

export const DARKEN = 'invert(1) hue-rotate(180deg) contrast(.86)';
const RESTORE = 'contrast(1.1628) hue-rotate(180deg) invert(1)';

// A pin is drawn to the right of its point and above it.
export const PIN_SIZE = 28;
export const BUBBLE_HEIGHT = 30;

const QUOTED = `text-decoration: underline 2px ${LIGHT.red}; text-underline-offset: 4px; text-decoration-skip-ink: none`;
const GREEN = (percent) => `color-mix(in srgb, ${LIGHT.green} ${percent}%, transparent)`;

export const FRAME = `
  ::highlight(fusen) { ${QUOTED}; background: ${LIGHT['red-tint']}; }
  ::highlight(fusen-focus) { ${QUOTED}; background: ${LIGHT['red-focus']}; }
  html[data-fusen-mode="comment"], html[data-fusen-mode="comment"] * { cursor: crosshair !important; }
`;

// What fusen draws on the page's own parts. A photo of the page has none of it.
export const MARKS = `
  html[data-fusen-invert] :is(img, picture, video, canvas, iframe, embed, object) { filter: ${RESTORE}; }
  [data-fusen-changed] { outline: 2px solid ${GREEN(55)} !important; outline-offset: 3px; border-radius: 3px; }
  [data-fusen-flash] { animation: fusen-flash 1.2s ease-out; }
  [data-fusen-updated] { animation: fusen-updated 4.5s ease-out; }
  @keyframes fusen-flash { from { box-shadow: 0 0 0 8px ${GREEN(40)}; } to { box-shadow: 0 0 0 0 transparent; } }
  @keyframes fusen-updated { 0%, 30% { box-shadow: inset 0 0 0 100vmax ${GREEN(18)}; } 100% { box-shadow: inset 0 0 0 100vmax transparent; } }
  @media (prefers-reduced-motion: reduce) { [data-fusen-flash], [data-fusen-updated] { animation: none; } }
`;

export const PAGE = `
  ${FRAME}
  html::after { content: ""; display: block; height: var(--fusen-room, 0px); }
`;

const BASE = `
  .ui {
    ${declarations(LIGHT)}
    --shadow: 0 1px 2px rgb(17 19 24 / 5%), 0 10px 30px rgb(17 19 24 / 14%);
    --serif: "Iowan Old Style", Charter, "Source Serif Pro", Georgia, serif;
    --avatar: 18px;
    --avatar-gap: 8px;
    --row-pad: 8px;
    --mono: ui-monospace, "SF Mono", "JetBrains Mono", Menlo, monospace;
    color-scheme: light;
    font: 13px/1.45 -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", system-ui, sans-serif; color: var(--ink);
  }
  .ui[data-theme="dark"] {
    ${declarations(DARK)}
    --shadow: 0 1px 2px rgba(0,0,0,.4), 0 10px 30px rgba(0,0,0,.55);
    color-scheme: dark;
  }
  * { box-sizing: border-box; }
  button { font: inherit; cursor: pointer; border: none; background: none; color: inherit; padding: 0; }
  button:disabled { cursor: default; }
  :focus-visible { outline: 2px solid var(--ink); outline-offset: 2px; }
  ::placeholder { color: var(--faint); }
  .ic { display: grid; place-items: center; width: 16px; height: 16px; flex: none; }
  .ic svg { width: 100%; height: 100%; display: block; }
  code { font: 11.5px var(--mono); color: var(--ink); }

  .layer { position: fixed; left: 0; top: 0; pointer-events: none; }
  .pins { position: fixed; inset: 0; overflow: clip; pointer-events: none; }
  .scroller { position: absolute; left: 0; top: 0; width: 0; height: 0; will-change: transform; }
  .scroller > * { pointer-events: auto; }
  .scroller > .peek { pointer-events: none; }

  .dock { position: absolute; inset: 0; pointer-events: none; }
  .dock > * { position: absolute; left: 0; top: 0; pointer-events: auto; max-width: calc(100% - 24px); }
  .dpop.wide { width: calc(100% - 24px); }
  .dpop.wide > * { width: 100%; }
  .card { background: var(--card); border: 1px solid var(--line); border-radius: 13px; box-shadow: var(--shadow); color: var(--ink); }

  .toolbar { display: flex; align-items: center; gap: 2px; padding: 5px; background: var(--card); border: 1px solid var(--line); border-radius: 13px; box-shadow: var(--shadow); user-select: none; -webkit-user-select: none; touch-action: none; white-space: nowrap; }
  .toolbar.dragging { cursor: grabbing; box-shadow: 0 16px 40px rgb(0 0 0 / 30%); }
  .toolbar.dragging * { cursor: grabbing; }
  .toolbar.busy::before { content: ""; position: absolute; left: 10px; right: 10px; top: -2px; height: 3px; border-radius: 3px; background: linear-gradient(90deg, transparent, var(--red) 35%, var(--red) 65%, transparent) 0 0 / 35% 100% no-repeat; filter: drop-shadow(0 0 3px var(--red)); animation: slide 1.2s linear infinite; }
  @keyframes slide { from { background-position: -40% 0; } to { background-position: 140% 0; } }
  .grip { position: relative; display: grid; place-items: center; width: 16px; height: 32px; border-radius: 6px; color: var(--faint); cursor: grab; }
  .grip:hover { color: var(--muted); }
  .grip .ic { width: 14px; height: 14px; }
  .tool { position: relative; display: grid; place-items: center; width: 34px; height: 32px; border-radius: 8px; color: var(--muted); }
  .tool > .ic { width: 17px; height: 17px; }
  .tool:hover, .tool.open { background: var(--wash); color: var(--ink); }
  .tool.sharing { color: var(--green); }
  .tool.sharing:hover, .tool.sharing.open { background: color-mix(in srgb, var(--green) 14%, transparent); }
  .tool .ndot { position: absolute; top: 6px; right: 7px; box-shadow: 0 0 0 2px var(--card); }
  .tool .pdot { position: absolute; top: 5px; right: 5px; box-shadow: 0 0 0 2px var(--card); }
  .tool .pdot.stuck { background: var(--red-strong); }
  .note.spot-gone { margin: -2px 0 6px; }
  .pdot { display: inline-block; width: 8px; height: 8px; flex: none; border-radius: 50%; background: var(--amber); }
  .gdot { display: inline-block; width: 8px; height: 8px; flex: none; border-radius: 50%; background: var(--green); }
  .sep { width: 1px; height: 18px; margin: 0 5px; background: var(--line); flex: none; }
  .pagename { position: relative; display: flex; align-items: center; gap: 8px; height: 32px; padding: 0 7px 0 8px; border-radius: 8px; color: var(--ink); font-size: 12.5px; font-weight: 600; }
  button.pagename:hover, .pagename.site:hover, .pagename.open { background: var(--wash); }
  .pagename.site { gap: 6px; min-width: 0; text-decoration: none; }
  .pagename.site .word { overflow: hidden; text-overflow: ellipsis; }
  .pagename.site ~ .tool { flex: none; }
  .pagename.site .ic:last-child { width: 12px; height: 12px; margin-left: -2px; color: var(--muted); }
  .pagename .t { max-width: 96px; overflow: hidden; text-overflow: ellipsis; }
  .pagename .caret { margin-left: -4px; color: var(--faint); }
  .pagename .caret .ic { width: 11px; height: 11px; }
  .cgroup { display: flex; align-items: center; height: 32px; margin: 0 2px; border-radius: 9px; box-shadow: inset 0 0 0 1px var(--line); }
  .cgroup .half { position: relative; display: flex; align-items: center; gap: 6px; height: 100%; padding: 0 10px; color: var(--muted); }
  .cgroup .half:first-child { border-radius: 9px 0 0 9px; }
  .cgroup .half:last-child { border-radius: 0 9px 9px 0; }
  .cgroup .half:hover, .cgroup .half.open { background: var(--wash); color: var(--ink); }
  .cgroup .half.on { background: var(--ink); color: var(--card); }
  .cgroup .half b { font: 600 12px var(--mono); }
  .cgroup .cicon { position: relative; display: flex; }
  .cgroup .newdot { position: absolute; top: -2px; right: -3px; width: 7px; height: 7px; border-radius: 50%; background: var(--red); box-shadow: 0 0 0 2px var(--card); }
  .cgroup > i { width: 1px; height: 100%; background: var(--line); }
  .status { position: relative; display: flex; align-items: center; gap: 7px; height: 32px; padding: 0 8px; border-radius: 8px; }
  .status .state { font: 12px var(--mono); color: var(--muted); }
  .faces { position: relative; display: flex; align-items: center; height: 32px; padding: 0 6px; border-radius: 8px; flex: none; }
  .faces:hover, .faces.open { background: var(--wash); }
  .face { display: grid; place-items: center; width: 24px; height: 24px; flex: none; border-radius: 50%; background: #6b5ce7; color: #fff; font-size: 11px; font-weight: 600; line-height: 1; box-shadow: 0 0 0 2px var(--card); }
  .face.owner { background: var(--ink); color: var(--card); }
  .faces .face + .face { margin-left: -7px; }
  .face.more { background: var(--wash); color: var(--muted); font-family: var(--mono); font-size: 10px; }
  .plist { width: 240px; padding: 6px; }
  .prow { display: flex; align-items: center; gap: 10px; padding: 6px 8px; }
  .prow .face { box-shadow: none; }
  .prow .meta { display: grid; min-width: 0; }
  .prow small { color: var(--muted); font-size: 12px; }
  .dot { display: inline-block; width: 7px; height: 7px; border-radius: 50%; flex: none; }
  .dot.listening, .dot.working { background: var(--green); box-shadow: 0 0 0 3px color-mix(in srgb, var(--green) 22%, transparent); }
  .dot.offline, .dot.updating { box-shadow: inset 0 0 0 1.5px var(--faint); }
  .dot.stopped { width: 9px; height: 9px; box-shadow: inset 0 0 0 1.5px var(--red-strong); }
  .status .state.stopped { color: var(--red-strong); }
  .dot.working { animation: pulse 1.3s ease-in-out infinite; }
  @keyframes pulse { 0%, 100% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--green) 55%, transparent); } 50% { box-shadow: 0 0 0 4px transparent; } }
  .spin { width: 12px; height: 12px; flex: none; border-radius: 50%; border: 2px solid color-mix(in srgb, var(--red) 25%, transparent); border-top-color: var(--red); animation: rot .8s linear infinite; }
  @keyframes rot { to { transform: rotate(360deg); } }

  @media (hover: hover) {
    [data-tip]:hover::after { content: attr(data-tip); position: absolute; bottom: calc(100% + 8px); left: 50%; transform: translateX(-50%); padding: 5px 8px; border-radius: 6px; background: var(--ink); color: var(--card); font: 500 12px/1 -apple-system, BlinkMacSystemFont, "Inter", system-ui, sans-serif; white-space: nowrap; pointer-events: none; z-index: 20; animation: tip .12s ease-out .4s both; }
    .dock[data-bar="top"] .toolbar [data-tip]:hover::after { bottom: auto; top: calc(100% + 8px); }
    .toolbar.dragging [data-tip]:hover::after, .dock:has(.listpop, .menu, .panel, .pal) .toolbar [data-tip]:hover::after { display: none; }
    .pal .item [data-tip]:hover::after { inset: 50% calc(100% + 6px) auto auto; transform: translateY(-50%); }
    @keyframes tip { from { opacity: 0; } }
  }

  .menu { width: 240px; padding: 5px; }
  .menu button { display: flex; align-items: center; gap: 10px; width: 100%; height: 34px; padding: 0 10px; border-radius: 8px; text-align: left; color: var(--ink); text-decoration: none; }
  .menu button:hover, .menu :focus-visible { background: var(--wash); outline: none; }
  .menu .ic { color: var(--muted); }
  .menu hr { border: 0; border-top: 1px solid var(--line); margin: 5px 2px; }
  .menu .tag { margin-left: auto; padding: 1px 6px; border-radius: 6px; font: 600 11px var(--mono); background: color-mix(in srgb, var(--red) 14%, transparent); color: var(--red); }
  .menu button.update .ic { color: var(--red); }
  .menu button.site { color: var(--muted); }
  .menu button.site:hover, .menu button.site:focus-visible { color: var(--ink); }
  .menu button.site .ic:last-child { width: 14px; height: 14px; margin-left: auto; color: var(--faint); }
  .menu button.site:hover .ic:last-child, .menu button.site:focus-visible .ic:last-child { color: var(--muted); }
  .logo svg path { fill: var(--red); }

  .listpop { width: min(340px, calc(100vw - 24px)); max-height: min(420px, var(--avail, 420px)); overflow: auto; padding: 5px; }
  .tabs { position: sticky; top: 0; z-index: 1; display: flex; gap: 2px; padding: 3px; margin: 0 0 4px; border-radius: 9px; background: var(--wash); }
  .tabs button { flex: 1; height: 26px; border-radius: 7px; color: var(--muted); font-size: 12px; font-weight: 600; }
  .tabs button.on { background: var(--card); color: var(--ink); box-shadow: 0 1px 2px rgb(0 0 0 / 12%); }
  .citem { display: grid; grid-template-columns: 24px minmax(0, 1fr); gap: 1px 10px; width: 100%; padding: 8px; border-radius: 9px; text-align: left; }
  .citem:hover { background: var(--wash); }
  .mp { grid-row: span 2; position: relative; width: 22px; height: 22px; margin-top: 1px; border-radius: 11px 11px 11px 3px; display: grid; place-items: center; font: 600 11px/1 var(--mono); background: var(--ink); color: var(--card); }
  .mp.queued, .mp.working { background: var(--red-strong); color: #fff; }
  .mp.noanswer { background: var(--muted); color: var(--card); }
  .mp.resolved { background: var(--card); color: var(--faint); box-shadow: inset 0 0 0 1.5px var(--line); }
  .mp .new { position: absolute; top: -3px; right: -3px; width: 9px; height: 9px; border-radius: 50%; background: var(--red); border: 2px solid var(--card); }
  .citem .top { display: flex; align-items: center; gap: 6px; min-width: 0; font-size: 12px; color: var(--muted); }
  .citem .top b { color: var(--ink); font-weight: 600; }
  .citem .top .label { margin-left: auto; height: 18px; font-size: 11px; }
  .citem p { margin: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .citem.unread p { font-weight: 600; }
  .citem small { grid-column: 2; color: var(--muted); font-size: 12px; }
  .lhead { padding: 8px 8px 2px; color: var(--muted); font-size: 11.5px; font-weight: 600; }
  .empty { margin: 0; padding: 18px 12px; color: var(--muted); text-align: center; }

  .toast { display: flex; align-items: center; gap: 10px; min-height: 38px; max-width: min(460px, calc(100vw - 24px)); padding: 4px 6px 4px 12px; border-radius: 19px; background: var(--ink); color: var(--card); font-weight: 500; line-height: 1.3; box-shadow: var(--shadow); animation: up .25s ease-out; }
  .toast:not(:has(button)) { padding-right: 14px; }
  .toast > span { padding: 5px 0; }
  .toast.bad { background: #c9361b; color: #fff; }
  .toast .spin { width: 14px; height: 14px; border-color: color-mix(in srgb, var(--card) 35%, transparent); border-top-color: var(--card); }
  .toast .av { margin-left: -4px; box-shadow: none; }
  .toast button { flex: none; height: 28px; padding: 0 11px; border-radius: 14px; background: color-mix(in srgb, var(--card) 18%, transparent); font-weight: 600; font-size: 12px; white-space: nowrap; }
  .toast button:hover { background: color-mix(in srgb, var(--card) 28%, transparent); }
  .pill { display: flex; align-items: center; gap: 4px; min-height: 38px; padding: 4px 5px 4px 6px; border-radius: 19px; background: var(--card); border: 1px solid var(--line); box-shadow: var(--shadow); font-weight: 500; white-space: nowrap; animation: up .25s ease-out; }
  .pill-main { display: flex; align-items: center; gap: 8px; height: 30px; padding: 0 9px; border-radius: 15px; }
  button.pill-main:hover { background: var(--wash); }
  .pill .sub { color: var(--muted); font-weight: 400; }
  .pill .ic { width: 14px; height: 14px; color: var(--muted); }
  .pill .btn { border-radius: 14px; }
  @keyframes up { from { transform: translateY(12px); opacity: 0; } }
  @keyframes down { from { transform: translateY(-12px); opacity: 0; } }
  .dock[data-bar="top"] .toast, .dock[data-bar="top"] .pill { animation-name: down; }

  .away { position: fixed; left: 50%; transform: translateX(-50%); display: flex; align-items: center; gap: 10px; height: 36px; padding: 0 16px; border-radius: 18px; background: var(--card); border: 1px solid var(--line); box-shadow: var(--shadow); font-weight: 500; white-space: nowrap; pointer-events: auto; }
  .away u { text-underline-offset: 3px; text-decoration-color: var(--faint); }
  .bubble { position: absolute; transform: translateX(-50%); display: flex; align-items: center; gap: 6px; height: ${BUBBLE_HEIGHT}px; padding: 0 12px; border-radius: 8px; background: var(--ink); color: var(--card); font-weight: 500; box-shadow: var(--shadow); }
  .peek { position: absolute; max-width: 260px; margin: -30px 0 0 34px; padding: 6px 9px; border-radius: 8px; background: var(--ink); color: var(--card); font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

  .pin { position: absolute; width: ${PIN_SIZE}px; height: ${PIN_SIZE}px; margin-top: -${PIN_SIZE}px; border-radius: 14px 14px 14px 3px; display: grid; place-items: center; font: 600 12px/1 var(--mono); background: var(--ink); color: var(--card); box-shadow: 0 0 0 2px var(--card), 0 3px 10px rgba(0,0,0,.28); transition: transform .12s; }
  .pin.removed { background: var(--card); color: var(--ink); box-shadow: none; border: 2px dashed var(--ink); }
  .pin.changed::before, .pin.unsure::before { content: ""; position: absolute; bottom: -3px; right: -3px; width: 9px; height: 9px; border-radius: 50%; background: var(--amber); border: 2px solid var(--card); }
  .pin:hover, .pin.open { transform: scale(1.12); }
  .pin.draft, .pin.queued, .pin.working { background: var(--red-strong); color: #fff; }
  .pin.noanswer { background: var(--muted); color: var(--card); }
  .pin.resolved { background: var(--card); color: var(--faint); box-shadow: 0 0 0 1.5px var(--line), 0 2px 6px rgba(0,0,0,.12); }
  .pin .new { position: absolute; top: -4px; right: -4px; width: 11px; height: 11px; border-radius: 50%; background: var(--red); border: 2px solid var(--card); }
  .pin.working::after { content: ""; position: absolute; inset: -2px; border-radius: inherit; animation: ring 1.4s ease-out infinite; }
  .pin .typing { position: absolute; left: 50%; top: -30px; transform: translateX(-50%); display: flex; gap: 3px; padding: 6px 7px; border-radius: 9px; background: var(--card); box-shadow: var(--shadow); }
  .typing i, .typerow i { width: 5px; height: 5px; border-radius: 50%; background: var(--muted); animation: blink 1.2s infinite; }
  .typing i:nth-child(2), .typerow i:nth-child(2) { animation-delay: .2s; }
  .typing i:nth-child(3), .typerow i:nth-child(3) { animation-delay: .4s; }
  .pin.flash { animation: flash 1.1s ease-out 2; }
  @keyframes ring { 0% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--red) 55%, transparent); } 100% { box-shadow: 0 0 0 12px transparent; } }
  @keyframes blink { 0%, 80%, 100% { opacity: .25; } 40% { opacity: 1; } }
  @keyframes flash { 0% { transform: scale(1); } 30% { transform: scale(1.35); } 100% { transform: scale(1); } }

  .pop { position: absolute; width: 320px; padding: 12px; }
  .pop.sized { display: flex; flex-direction: column; }
  .pop.sized > * { flex: none; }
  .pop.sized > .msgs { flex: 1 1 auto; min-height: 0; max-height: none; }
  .pop.resizing { user-select: none; -webkit-user-select: none; }
  .corner { position: absolute; display: grid; place-items: center; width: 18px; height: 18px; color: var(--faint); opacity: .6; cursor: nwse-resize; touch-action: none; }
  .corner .ic { width: 11px; height: 11px; }
  .corner.right { right: 0; }
  .corner.left { left: 0; }
  .corner.bottom { bottom: 0; }
  .corner.top { top: 0; }
  .corner.left.bottom, .corner.right.top { cursor: nesw-resize; }
  .corner.left .ic { scale: -1 1; }
  .corner.top .ic { scale: 1 -1; }
  .corner.left.top .ic { scale: -1 -1; }
  .pop:hover .corner, .pop.resizing .corner, .corner:focus-visible { opacity: 1; color: var(--muted); }
  .thead { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; }
  .thead b { font-weight: 600; }
  .tnum { font: 600 12px var(--mono); color: var(--muted); }
  .sp { margin-left: auto; }
  .hb { position: relative; display: grid; place-items: center; flex: none; width: 26px; height: 26px; border-radius: 7px; color: var(--faint); }
  .hb:hover { background: var(--wash); color: var(--ink); }
  .hb .ic { width: 15px; height: 15px; }
  .label { display: inline-flex; align-items: center; gap: 5px; height: 20px; padding: 0 7px; border-radius: 6px; background: var(--wash); color: var(--muted); font-size: 11.5px; font-weight: 500; white-space: nowrap; }
  .label.red { background: var(--red-tint); color: var(--red-strong); }
  .quote { margin: -2px 0 10px; padding-left: 10px; border-left: 2px solid var(--red); font: italic 13.5px/1.45 var(--serif); color: var(--muted); overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
  .msgs { display: grid; align-content: start; margin: 0 -8px; padding: 0 8px; max-height: 300px; overflow: auto; overscroll-behavior: contain; scrollbar-width: thin; }
  .msg, .typerow { margin: 0 -8px; padding: 6px var(--row-pad); border-radius: 8px; }
  .msg { position: relative; display: grid; grid-template-columns: var(--avatar) minmax(0, 1fr); column-gap: var(--avatar-gap); }
  .msg.gone .body { color: var(--muted); font-style: italic; }
  .msg.doomed:has(+ .doomed, + .rowconfirm) { border-bottom-left-radius: 0; border-bottom-right-radius: 0; }
  .msg.doomed + .doomed { border-top-left-radius: 0; border-top-right-radius: 0; }
  .av { grid-row: span 3; display: grid; place-items: center; width: var(--avatar); height: var(--avatar); margin-top: 1px; border-radius: 50%; background: var(--ink); color: var(--card); font-size: 10px; font-weight: 600; line-height: 1; }
  .av.agent { background: var(--red-strong); color: #fff; }
  .av.agent .ic { width: 11px; height: 11px; }
  .av.guest { background: #6b5ce7; color: #fff; }
  .toast .av { width: 22px; height: 22px; font-size: 11px; background: var(--card); color: var(--ink); }
  .toast .av.agent { background: var(--red-strong); color: #fff; }
  .toast .av.guest { background: #6b5ce7; color: #fff; }
  .who { display: flex; align-items: center; gap: 6px; color: var(--ink); font-size: 12.5px; font-weight: 600; line-height: 20px; }
  .who .meta { font: 400 11px var(--mono); color: var(--faint); }
  .ndot { width: 7px; height: 7px; border-radius: 50%; background: var(--red); }
  .body { white-space: pre-wrap; overflow-wrap: anywhere; }
  .md { white-space: normal; }
  .md > :first-child { margin-top: 0; }
  .md > :last-child { margin-bottom: 0; }
  .md p { margin: 0 0 6px; }
  .md .h { margin: 8px 0 4px; font-weight: 650; }
  .md ul, .md ol { margin: 2px 0 6px; padding-left: 18px; }
  .md li { margin: 1px 0; }
  .md li::marker { color: var(--faint); }
  .md li > :is(ul, ol, p, .mcode) { margin-top: 2px; margin-bottom: 2px; }
  .md code { padding: 1px 4px; border-radius: 4px; background: var(--wash); }
  .md a { color: inherit; text-decoration: underline; text-decoration-color: var(--faint); text-underline-offset: 2px; }
  .md a:hover { text-decoration-color: currentColor; }
  .md blockquote { margin: 4px 0 6px; padding-left: 9px; border-left: 2px solid var(--line); color: var(--muted); }
  .md hr { margin: 8px 0; border: 0; border-top: 1px solid var(--line); }
  .md del { color: var(--muted); }
  .mcode { position: relative; margin: 4px 0 8px; border-radius: 8px; background: var(--wash); }
  .mcode pre { margin: 0; padding: 8px 40px 8px 10px; overflow: auto; font: 11.5px/1.5 var(--mono); white-space: pre; scrollbar-width: thin; }
  .mcode code { padding: 0; background: none; }
  .mcopy { position: absolute; top: 4px; right: 4px; display: inline-flex; align-items: center; gap: 4px; height: 24px; min-width: 24px; padding: 0 5px; justify-content: center; border-radius: 6px; background: var(--wash); color: var(--faint); font-size: 11.5px; font-weight: 500; }
  .mcopy:hover, .mcopy:focus-visible { background: var(--line); color: var(--ink); }
  .mcopy.copied { color: var(--green); }
  .mcopy .ic { width: 13px; height: 13px; }
  .mtable { margin: 4px 0 8px; overflow-x: auto; scrollbar-width: thin; }
  .md table { border-collapse: collapse; font-size: 12px; }
  .md th, .md td { padding: 3px 8px; border-bottom: 1px solid var(--line); text-align: left; white-space: nowrap; }
  .md th { color: var(--muted); font-weight: 600; }
  .racts { grid-column: 2; display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .racts:has(> .mini, > .rowact) { margin-top: 6px; }
  .mini { display: inline-flex; align-items: center; height: 24px; padding: 0 8px; border-radius: 6px; box-shadow: inset 0 0 0 1px var(--line); color: var(--ink); font-size: 12px; font-weight: 600; }
  .mini:hover { background: var(--card); }
  .lane { --row-pad: 4px; display: grid; margin: 4px -8px; padding: 3px; border-radius: 10px; border: 1px dashed color-mix(in srgb, var(--muted) 45%, transparent); }
  .lane > :is(.msg, .typerow, .confirm.rowconfirm) { margin-inline: 0; }
  .lane-h { display: flex; align-items: center; gap: 6px; padding: 4px 4px 2px; color: var(--muted); font-size: 12px; font-weight: 600; }
  .lane-h .ic { width: 12px; height: 12px; }
  .typerow { display: flex; align-items: center; gap: 4px; color: var(--muted); font-size: 12px; }
  .typerow span { margin-right: 4px; }

  .mdel { position: absolute; top: 4px; right: 4px; display: grid; place-items: center; width: 24px; height: 24px; border-radius: 6px; color: var(--muted); opacity: 0; }
  .mdel .ic { width: 14px; height: 14px; }
  .mdel:hover { background: var(--red-tint); color: var(--red-strong); }
  .msg:focus-within .mdel, .mdel:focus-visible { opacity: 1; }
  .msg .btn.rowact { color: var(--red-strong); }
  .confirm.rowconfirm { margin: 0 -8px 4px; padding: 4px var(--row-pad) 10px calc(var(--row-pad) + var(--avatar) + var(--avatar-gap)); border-radius: 0 0 8px 8px; }
  @media (hover: hover) {
    .msg.can:hover { background: var(--wash); }
    .msg.can:hover .mdel { opacity: 1; }
  }
  .msg.shown, .msg.selected { background: var(--wash); }
  .msg.doomed, .msg.doomed:hover { background: var(--red-tint); }

  .msg .tag { margin-left: auto; height: 18px; padding: 0 6px; border-radius: 6px; box-shadow: inset 0 0 0 1px var(--line); color: var(--muted); font-size: 11px; font-weight: 600; line-height: 18px; white-space: nowrap; }
  .msg .tag:hover { color: var(--ink); background: var(--wash); }
  .msg .tag.on { background: var(--ink); color: var(--card); box-shadow: none; }
  @media (hover: hover) { .msg.can .tag { margin-right: 24px; } }

  .shot { flex: none; margin: 0 0 10px; border: 1px solid var(--line); border-radius: 9px; background: var(--card); overflow: hidden; }
  .views { position: relative; display: grid; }
  .shot[data-changes] .views { cursor: pointer; }
  .lens { grid-area: 1 / 1; position: relative; display: block; overflow: hidden; background: #fff; }
  .lens.off { visibility: hidden; }
  .lens img { position: absolute; max-width: none; user-select: none; -webkit-user-select: none; }
  .lens i { position: absolute; pointer-events: none; }
  .lens .mark { border-radius: 7px; box-shadow: 0 0 0 2px var(--red), 0 0 0 5px var(--red-tint); }
  .lens .line { background: var(--red-tint); border-bottom: 2px solid var(--red); }
  .lens .gapmark { border-top: 2px dashed var(--red); }
  .lens .gapmark::after { content: "It was here"; position: absolute; left: 0; top: -10px; padding: 1px 6px; border-radius: 5px; background: var(--red-strong); color: #fff; font: 600 10.5px/1.5 -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", system-ui, sans-serif; font-style: normal; white-space: nowrap; }
  .grow { position: absolute; right: 6px; top: 6px; z-index: 1; display: grid; place-items: center; width: 24px; height: 24px; border-radius: 7px; background: var(--card); color: var(--muted); box-shadow: 0 0 0 1px var(--line), 0 1px 3px rgb(17 19 24 / 12%); }
  .grow:hover { color: var(--ink); }
  .grow .ic { width: 13px; height: 13px; }
  .shotbar { display: flex; align-items: center; gap: 4px; min-height: 34px; padding: 3px 3px 3px 4px; border-top: 1px solid var(--line); }
  .shotbar .seg { flex: none; }
  .shotbar .seg button { padding: 0 10px; }
  .shotbar > [data-fold] { margin-left: auto; }
  .shotbar > .stepper + [data-fold] { margin-left: 0; }
  .shotbar .when { flex: 1; min-width: 0; padding-left: 5px; color: var(--muted); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .shotbar .mini-lens { width: 40px; flex: none; border-radius: 4px; box-shadow: 0 0 0 1px var(--line); }
  .shot.folded .shotbar { border-top: 0; }
  .shot.folded [data-fold] .ic { rotate: 180deg; }
  .stepper { display: flex; align-items: center; margin-left: auto; color: var(--muted); font-size: 12px; white-space: nowrap; }
  .stepper .hb { width: 20px; height: 26px; }
  .stepper .hb:disabled { opacity: .35; }
  .stepper .hb .ic { width: 13px; height: 13px; }

  .viewer { position: absolute; inset: 0; z-index: 30; display: grid; place-items: center; pointer-events: auto; }
  .vcard { position: relative; width: min(900px, calc(100% - 40px)); max-height: calc(100% - 24px); overflow: auto; padding: 12px; }
  .vhead { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; }
  .vhead .stepper { margin-left: 4px; color: var(--ink); font-size: 13px; font-weight: 600; }
  .pair { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
  .pair figure { margin: 0; min-width: 0; }
  .pair .lens { border-radius: 9px; box-shadow: 0 0 0 1px var(--line); }
  .pair figcaption { margin-top: 7px; color: var(--muted); font-size: 12px; }
  .pair figcaption b { color: var(--ink); font-weight: 600; }
  .vsaid { display: grid; gap: 2px; margin: 10px 0 0; color: var(--muted); font-size: 12.5px; overflow-wrap: anywhere; }
  .vsaid b { color: var(--ink); font-weight: 600; }
  @media (max-width: 560px) {
    .pair { grid-template-columns: 1fr; }
    .vcard { width: calc(100% - 16px); }
  }

  .rbox { position: relative; margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--line); }
  .rbox.flat { margin-top: 0; padding-top: 0; border-top: 0; }
  textarea, input.name { display: block; width: 100%; font: inherit; color: var(--ink); background: none; border: 1px solid var(--line); border-radius: 8px; outline: none; }
  textarea { min-height: 38px; max-height: 160px; padding: 8px 10px; resize: none; overflow-y: auto; }
  .rbox.flat textarea { min-height: 58px; }
  input.name { height: 34px; padding: 0 10px; margin-bottom: 8px; }
  textarea:focus, input.name:focus { border-color: var(--ink); outline: none; }
  .rbox.priv textarea { border-style: dashed; background: var(--wash); }
  .privnote { display: flex; align-items: center; gap: 6px; margin-bottom: 6px; color: var(--muted); font-size: 12px; font-weight: 600; }
  .privnote .ic { width: 12px; height: 12px; }
  .ract { position: relative; display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 8px; }
  .ract .hint { color: var(--muted); font-size: 12px; }
  .split { display: flex; }
  .split .btn:first-child { border-radius: 8px 0 0 8px; }
  .split .caret { width: 28px; padding: 0; justify-content: center; border-radius: 0 8px 8px 0; box-shadow: inset 1px 0 0 rgb(255 255 255 / 28%); }
  .split .btn.ink.caret { box-shadow: inset 1px 0 0 color-mix(in srgb, var(--card) 28%, transparent); }
  .splitmenu { position: absolute; left: 0; bottom: 36px; z-index: 4; width: 290px; padding: 5px; }
  .splitmenu.down { top: calc(100% + 6px); bottom: auto; }
  .splitmenu button { display: flex; align-items: flex-start; gap: 10px; width: 100%; padding: 8px 9px; border-radius: 8px; text-align: left; }
  .splitmenu button .ic { margin-top: 2px; color: var(--muted); }
  .splitmenu button span { display: grid; line-height: 1.35; }
  .splitmenu button:hover, .splitmenu button.on, .splitmenu :focus-visible { background: var(--wash); outline: none; }
  .splitmenu b { font-weight: 600; }
  .splitmenu small { color: var(--muted); font-size: 12px; }

  .btn { display: inline-flex; align-items: center; gap: 6px; height: 30px; padding: 0 11px; border-radius: 8px; font-weight: 600; white-space: nowrap; }
  .btn .ic { width: 14px; height: 14px; }
  .btn.ink { background: var(--ink); color: var(--card); }
  .btn.red { background: var(--red-strong); color: #fff; }
  .btn.red:hover:not(:disabled) { background: var(--red-strong-hover); }
  .btn.ghost { box-shadow: inset 0 0 0 1px var(--line); color: var(--ink); }
  .btn.ghost:hover:not(:disabled), .btn.pressed { background: var(--wash); }
  .btn.danger { background: #c9361b; color: #fff; }
  .btn.sm { height: 26px; padding: 0 9px; font-size: 12px; }
  .btn.sq { width: 32px; padding: 0; justify-content: center; }
  .btn:disabled { opacity: .45; }

  .sheet { display: flex; flex-direction: column; max-height: var(--avail, 70vh); padding: 4px 14px 14px; border-radius: 18px; overflow: hidden; }
  .sheet:has(.splitmenu) { overflow: visible; }
  .sheet .msgs { max-height: none; min-height: 0; flex: 1 1 auto; }
  .sheet .thead, .sheet .quote { flex: none; }
  .grab { position: relative; display: block; width: 100%; height: 18px; flex: none; }
  .grab::after { position: absolute; left: 50%; top: 6px; width: 36px; height: 4px; margin-left: -18px; border-radius: 2px; background: var(--line); content: ''; }
  .sheet.folded .thead { margin-bottom: 0; }
  .folded-line { flex: 1; min-width: 0; overflow: hidden; text-align: left; white-space: nowrap; text-overflow: ellipsis; color: var(--muted); }
  .folded-line b { color: var(--ink); font-weight: 600; }

  .panel { display: flex; flex-direction: column; width: min(400px, calc(100vw - 24px)); max-height: min(600px, var(--avail, 600px)); overflow: hidden; }
  .panel-head { display: flex; align-items: center; gap: 4px; padding: 10px 10px 10px 16px; border-bottom: 1px solid var(--line); }
  .panel-head > b { margin-right: auto; font-size: 15px; font-weight: 650; }
  .switch { position: relative; width: 36px; height: 22px; flex: none; border-radius: 11px; background: var(--line); transition: background .15s; }
  .switch i { position: absolute; top: 3px; left: 3px; width: 16px; height: 16px; border-radius: 50%; background: #fff; box-shadow: 0 1px 2px rgb(0 0 0 / 25%); transition: transform .15s; }
  .switch.on { background: var(--green); }
  .switch.on i { transform: translateX(14px); }
  .switch:disabled { opacity: .45; }

  .dock > .palette { inset: 0; max-width: none; }
  .scrim { position: absolute; inset: 0; background: rgb(0 0 0 / 34%); animation: fade .14s ease-out; }
  .pal-at { position: absolute; left: 50%; display: flex; flex-direction: column; width: min(620px, calc(100% - 24px)); transform: translateX(-50%); pointer-events: none; }
  .pal { --row: 52px; display: flex; flex-direction: column; max-height: min(560px, 100%); overflow: hidden; border-radius: 14px; pointer-events: auto; animation: rise .16s cubic-bezier(.2, .8, .2, 1); }
  @keyframes fade { from { opacity: 0; } }
  @keyframes rise { from { opacity: 0; transform: translateY(8px) scale(.985); } }
  .pal [data-tip] { position: relative; }
  .pal .search { display: flex; align-items: center; gap: 10px; flex: none; height: 52px; padding: 0 16px; border-bottom: 1px solid var(--line); cursor: text; }
  .pal .search > .ic { color: var(--faint); }
  .pal .search input { flex: 1; min-width: 0; border: 0; background: none; color: var(--ink); font: inherit; font-size: 15px; outline: none; }
  .pal .controls { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; flex: none; padding: 10px 12px 4px; }
  .seg { display: flex; gap: 2px; padding: 2px; border-radius: 8px; background: var(--wash); }
  .seg button { display: flex; align-items: center; gap: 6px; height: 26px; padding: 0 10px; border-radius: 6px; color: var(--muted); font-size: 12.5px; font-weight: 550; transition: color .12s, background .12s; }
  .seg button:hover { color: var(--ink); }
  .seg button.on { background: var(--card); color: var(--ink); box-shadow: 0 1px 2px rgb(0 0 0 / 16%), 0 0 0 1px var(--line); }
  .seg .n { color: var(--faint); font-variant-numeric: tabular-nums; }
  .seg button.on .n { color: var(--muted); }
  .seg .ic { width: 14px; height: 14px; }
  .pal .list { flex: 1 1 auto; min-height: 0; overflow: auto; padding: 0 8px 8px; overscroll-behavior: contain; scroll-padding: 8px; }
  .pal .sec { display: flex; align-items: center; height: 30px; margin-top: 4px; padding: 0 10px; color: var(--faint); font-size: 11.5px; font-weight: 600; }
  .pgroup { display: flex; align-items: center; gap: 9px; width: 100%; height: 36px; margin-top: 4px; padding: 0 10px 0 6px; border-radius: 8px; color: var(--muted); font-size: 12.5px; font-weight: 600; text-align: left; white-space: nowrap; }
  .pgroup:hover { color: var(--ink); }
  .pgroup .chev { color: var(--faint); transform: rotate(90deg); transition: transform .16s ease; }
  .pgroup .chev .ic { width: 12px; height: 12px; }
  .pgroup.folded .chev { transform: none; }
  .pgroup .tile { width: 20px; height: 20px; border-radius: 6px; font-size: 10.5px; }
  .pgroup .path { min-width: 0; overflow: hidden; text-overflow: ellipsis; color: var(--faint); font: 500 11px var(--mono); }
  .pgroup .count { color: var(--faint); font-weight: 500; opacity: 0; transition: opacity .16s; }
  .pgroup.folded .count { opacity: 1; }
  .pgroup .state { display: flex; align-items: center; gap: 7px; margin-left: auto; color: var(--muted); font-size: 12px; font-weight: 500; }
  .pgroup-rows { display: grid; grid-template-rows: 1fr; transition: grid-template-rows .18s ease; }
  .pgroup.folded + .pgroup-rows { grid-template-rows: 0fr; }
  .pgroup-rows > div { min-height: 0; overflow: hidden; }
  .pal .item { display: grid; grid-template-columns: 30px minmax(0, 1fr) auto 28px; align-items: center; gap: 0 12px; height: var(--row); padding: 0 6px 0 10px; border-radius: 10px; cursor: pointer; }
  .pal .item.flat { grid-template-columns: minmax(0, 1fr) auto 28px; padding-left: 37px; }
  .pal .item.sel { background: var(--wash); }
  .pal .item.leaving { overflow: hidden; animation: leave .2s ease-in forwards; }
  @keyframes leave { to { height: 0; opacity: 0; } }
  .tile { display: grid; place-items: center; width: 30px; height: 30px; border-radius: 8px; background: var(--tile); color: #fff; font-size: 12.5px; font-weight: 700; }
  .tile .ic { width: 15px; height: 15px; }
  .pal .text { display: grid; min-width: 0; line-height: 1.4; }
  .pal .tt { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13.5px; font-weight: 600; }
  .pal .sub { display: flex; gap: 8px; overflow: hidden; color: var(--muted); font-size: 12px; white-space: nowrap; }
  .pal .sub b { color: var(--ink); font-weight: 600; }
  .pal .item.asking .sub { white-space: normal; }
  .pal .sub.bad { color: var(--red-strong); }
  .pal .file { overflow: hidden; text-overflow: ellipsis; color: var(--faint); }
  .facts { display: flex; align-items: center; gap: 12px; color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }
  .facts .new { display: flex; align-items: center; gap: 5px; color: var(--red); font-weight: 650; }
  .facts .new::before { content: ""; width: 6px; height: 6px; border-radius: 50%; background: var(--red); }
  .facts .cm, .facts .live, .facts .agent { display: flex; align-items: center; gap: 4px; }
  .facts .ic { width: 13px; height: 13px; }
  .facts .live { color: var(--green); }
  .bin { display: grid; place-items: center; width: 28px; height: 28px; border-radius: 7px; color: var(--faint); visibility: hidden; }
  .item.sel .bin { visibility: visible; }
  .bin:hover { background: var(--red-tint); color: var(--red-strong); }
  .bin .ic { width: 15px; height: 15px; }
  .pal .item.asking { height: auto; min-height: var(--row); padding-block: 6px; background: color-mix(in srgb, var(--red) 11%, var(--card)); cursor: default; }
  .tile.warn { background: var(--red-tint); color: var(--red-strong); }
  .pal .item.asking .text, .pal .ask { animation: fade .15s ease-out; }
  .pal .ask { display: flex; gap: 6px; grid-column: 3 / 5; justify-self: end; }
  .pal .item.flat .ask { grid-column: 2 / 4; }
  .pal .ask button { height: 28px; padding: 0 12px; border-radius: 7px; font-size: 12.5px; font-weight: 600; }
  .pal .ask .no { color: var(--muted); }
  .pal .ask .no:hover { background: color-mix(in srgb, var(--ink) 8%, transparent); color: var(--ink); }
  .pal .ask .yes { background: var(--red-strong); color: #fff; }
  .pal .ask .yes:hover:not(:disabled) { background: var(--red-strong-hover); }
  .pal .ask .yes:disabled { opacity: .6; }
  .pal .none { display: grid; gap: 2px; padding: 44px 16px; color: var(--muted); text-align: center; }
  .pal .none b { color: var(--ink); font-weight: 600; }
  .pal .foot { display: flex; align-items: center; gap: 18px; flex: none; height: 42px; padding: 0 14px; border-top: 1px solid var(--line); color: var(--muted); font-size: 12px; }
  .pal .act { display: flex; flex: none; align-items: center; gap: 7px; height: 28px; margin: 0 -6px; padding: 0 6px; border-radius: 6px; white-space: nowrap; }
  .pal .act:hover:not(:disabled) { background: var(--wash); color: var(--ink); }
  .pal .act:disabled { opacity: .45; cursor: default; }
  .pal .brand { display: flex; align-items: center; gap: 6px; min-width: 0; height: 28px; margin: 0 -6px 0 auto; padding: 0 6px; border-radius: 6px; color: var(--faint); text-decoration: none; }
  .pal .brand .ic { width: 13px; height: 13px; flex: none; }
  .pal .brand b { color: var(--muted); font-weight: 600; }
  .pal .brand .v { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .pal a.brand:hover { background: var(--wash); }
  .pal a.brand:hover b { color: var(--ink); }
  kbd { display: inline-grid; place-items: center; min-width: 20px; height: 20px; padding: 0 5px; border-radius: 5px; background: var(--wash); box-shadow: inset 0 0 0 1px var(--line); color: var(--ink); font-family: inherit; font-size: 11px; font-weight: 600; }

  .sbody { overflow: auto; padding: 0 12px 14px; }
  .grp { padding: 14px 4px 7px; color: var(--muted); font-size: 12px; font-weight: 600; }
  .places { border: 1px solid var(--line); border-radius: 12px; overflow: hidden; }
  .place + .place { border-top: 1px solid var(--line); }
  .ph { display: flex; align-items: center; gap: 10px; padding: 11px 12px; }
  .sdot { width: 8px; height: 8px; flex: none; border-radius: 50%; box-shadow: inset 0 0 0 1.5px var(--faint); }
  .place.on .sdot { background: var(--green); box-shadow: 0 0 0 3px color-mix(in srgb, var(--green) 22%, transparent); }
  .place.paused .sdot { background: var(--red-strong); box-shadow: 0 0 0 3px var(--red-tint); }
  .pic { width: 16px; height: 16px; margin: 0 -4px; color: var(--muted); }
  .pic .ic { width: 16px; height: 16px; }
  .pt { display: grid; min-width: 0; margin-right: auto; line-height: 1.3; }
  .pt b { font-size: 13.5px; font-weight: 600; }
  .pt small { color: var(--muted); font-size: 12px; }
  .pt small.warn, .note.warn { color: var(--red-strong); }
  .pb { display: grid; gap: 8px; padding: 0 12px 12px 30px; }
  .linkrow { display: flex; gap: 6px; }
  .linkrow input { flex: 1; min-width: 0; height: 32px; padding: 0 10px; border: 1px solid var(--line); border-radius: 8px; background: var(--wash); color: var(--ink); font: 12px var(--mono); outline: none; }
  .pb .meta { display: flex; align-items: center; gap: 8px; color: var(--muted); font-size: 12px; }
  .pb select, .expiry select { height: 26px; padding: 0 6px; border: 1px solid var(--line); border-radius: 7px; background: var(--card); color: var(--ink); font: 500 12px inherit; }
  .pb .meta select { margin-left: auto; }
  .qrrow { display: flex; align-items: center; gap: 12px; color: var(--muted); font-size: 12px; }
  .qrrow > span { display: grid; justify-items: start; gap: 8px; }
  .qr { width: 96px; height: 96px; flex: none; border-radius: 8px; border: 1px solid var(--line); }
  .confirm { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 10px; border-radius: 9px; background: var(--wash); font-size: 12.5px; }
  .confirm > span:first-child { flex: 1 1 150px; }
  .confirm.off { background: var(--red-tint); }
  .confirm .acts { display: flex; gap: 6px; margin-left: auto; }
  .confirm .expiry { display: flex; align-items: center; gap: 6px; color: var(--muted); }
  .confirm .note { flex-basis: 100%; }
  .pb .again { display: grid; justify-items: start; gap: 8px; }
  .note .more { color: inherit; text-decoration: underline; text-underline-offset: 2px; white-space: nowrap; }
  .toast code, .note code, .pt small code { padding: 1px 4px; border-radius: 4px; color: inherit; background: color-mix(in srgb, currentColor 14%, transparent); }
  .confirm.sf-check { margin: 0 12px 10px; }
  .alert { display: grid; gap: 6px; width: 100%; padding: 9px 11px; border-radius: 8px; border: 1px solid color-mix(in srgb, var(--red) 55%, transparent); background: color-mix(in srgb, var(--red) 8%, transparent); font-size: 12px; }
  .alert ul { margin: 0; padding-left: 16px; }
  .alert label { display: flex; align-items: center; gap: 6px; cursor: pointer; }
  .note { margin: 0; font-size: 12px; color: var(--muted); }
  .unanswered { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin: 2px 0 10px; }
  .updatecard { width: min(330px, calc(100vw - 24px)); padding: 14px; }
  .updatecard h3 { margin: 0 0 2px; font-size: 15px; }
  .updatecard .sub { margin: 0 0 10px; color: var(--muted); font-size: 13px; }
  .updatecard ul { display: grid; gap: 7px; margin: 0 0 14px; padding: 0; list-style: none; font-size: 13px; }
  .updatecard li { display: flex; gap: 9px; align-items: baseline; }
  .updatecard li::before { content: ''; flex: none; width: 5px; height: 5px; border-radius: 50%; background: var(--faint); transform: translateY(-2px); }
  .updatecard li > span { min-width: 0; overflow-wrap: anywhere; }
  .updatecard code { font-size: 12px; color: var(--muted); }
  .updatecard .acts { display: flex; gap: 8px; justify-content: flex-end; }
  .sf { display: flex; align-items: center; gap: 10px; padding: 12px 12px 12px 16px; border-top: 1px solid var(--line); }
  .ver { display: grid; margin-right: auto; line-height: 1.35; }
  .ver b { font-size: 13px; font-weight: 600; }
  .ver small { display: flex; align-items: center; gap: 6px; color: var(--muted); font-size: 12px; }

  @media (prefers-reduced-motion: reduce) {
    .toolbar.busy::before, .spin, .pin.working::after, .typing i, .typerow i, .pin.flash, .toast, .pill, .dot.working, .scrim, .pal, .pal .item.asking .text, .pal .ask { animation: none; }
    .pin, .switch, .switch i, .pgroup .chev, .pgroup .count, .pgroup-rows, .seg button { transition: none; }
    .pal .item.leaving { animation-duration: 1ms; }
  }
  .home { --stage: color-mix(in srgb, var(--wash) 50%, var(--card)); --grid: color-mix(in srgb, var(--line) 70%, transparent);
    --lift: 0 1px 2px rgb(17 19 24 / 5%), 0 18px 50px rgb(17 19 24 / 12%);
    position: relative; display: flex; flex-direction: column; min-height: 100vh; overflow: hidden; background: var(--stage); }
  .ui[data-theme="dark"] .home { --stage: color-mix(in srgb, var(--card) 80%, #000); --lift: 0 1px 2px rgb(0 0 0 / 40%), 0 18px 50px rgb(0 0 0 / 55%); }
  .home-grid, .home-mark { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
  .home-grid { background: linear-gradient(var(--grid) 1px, transparent 1px) center -1px / 32px 32px, linear-gradient(90deg, var(--grid) 1px, transparent 1px) center -1px / 32px 32px;
    mask-image: radial-gradient(60% 70% at 50% 35%, #000 30%, transparent 100%); }
  .home-mark { mask-image: radial-gradient(42% 52% at 50% 40%, transparent 62%, #000 100%), linear-gradient(#000 55%, transparent 95%); mask-composite: intersect; }
  .home-mark path { fill: var(--red); opacity: .07; }
  .home-top { position: relative; display: flex; align-items: center; padding: 22px 28px; }
  .home-brand { display: inline-flex; align-items: center; gap: 7px; font-size: 19px; font-weight: 650; letter-spacing: -.03em; }
  .home-brand .ic { width: 19px; height: 19px; }
  .home-docs { display: inline-flex; align-items: center; gap: 5px; height: 30px; margin-left: auto; padding: 0 10px; border-radius: 8px; color: var(--muted); font-size: 13px; font-weight: 500; text-decoration: none; }
  .home-docs:hover { background: var(--wash); color: var(--ink); }
  .home-docs .ic { width: 12px; height: 12px; }
  .home-main { position: relative; flex: 1; display: flex; flex-direction: column; align-items: center; padding: 6vh 20px 48px; }
  .home-lost { display: flex; align-items: center; gap: 8px; margin: 0 0 14px; color: var(--ink); font-size: 13.5px; }
  .home-lost .pdot.stuck { background: var(--red-strong); }
  .home-lost code { padding: 1px 5px; border-radius: 4px; font: 12px var(--mono); background: color-mix(in srgb, currentColor 9%, transparent); }
  .pal.page { --row: 54px; width: min(720px, 100%); max-height: calc(94vh - 122px); border-radius: 16px; box-shadow: var(--lift); animation: none; }
  .pal.page .controls { padding: 12px 14px 4px; }
  .pal.page .list { padding: 0 10px 10px; }
  .pal.page .sec { margin-top: 6px; }
  .pal.page .seg { padding: 3px; border-radius: 10px; }
  .pal.page .seg button { height: 28px; padding: 0 11px; border-radius: 7px; font-size: 13px; }
  .pal.page .search { height: 56px; padding: 0 18px; }
  .pal.page .search input { font-size: 15.5px; }
  .blank { position: relative; width: min(560px, 100%); height: 300px; overflow: hidden; background: var(--card); border: 1px solid var(--line); border-radius: 14px; box-shadow: var(--lift); }
  .blank-lines { padding: 34px 36px; }
  .blank-lines i { display: block; height: 10px; margin-bottom: 14px; border-radius: 5px; background: var(--wash); }
  .blank-lines i:first-child { width: 46%; height: 16px; margin-bottom: 24px; background: color-mix(in srgb, var(--line) 80%, var(--wash)); }
  .blank-lines i:nth-child(2) { width: 92%; } .blank-lines i:nth-child(3) { width: 84%; } .blank-lines i:nth-child(4) { width: 88%; } .blank-lines i:nth-child(5) { width: 52%; }
  .blank-lines i:nth-child(6) { width: 90%; margin-top: 26px; } .blank-lines i:nth-child(7) { width: 76%; } .blank-lines i:nth-child(8) { width: 83%; } .blank-lines i:nth-child(9) { width: 40%; }
  .blank-pin { position: absolute; left: 33%; top: 116px; display: grid; place-items: center; width: 28px; height: 28px; border-radius: 14px 14px 14px 3px; background: var(--red); color: #fff; font: 600 12px/1 var(--mono); box-shadow: 0 0 0 2px var(--card), 0 3px 10px rgb(0 0 0 / 28%); }
  .blank-note { position: absolute; left: calc(33% + 40px); top: 96px; width: min(310px, calc(67% - 56px)); padding: 14px 16px 15px; background: var(--card); border: 1px solid var(--line); border-radius: 13px; box-shadow: var(--lift); }
  .blank-who { display: flex; align-items: center; gap: 7px; font-weight: 600; }
  .blank-who .ic { width: 14px; height: 14px; }
  .blank-note h1 { margin: 8px 0 4px; font-size: 21px; line-height: 1.2; letter-spacing: -.025em; }
  .blank-note p { margin: 0; color: var(--muted); font-size: 14px; }
`;

const PHONE = `
    .tool, .status, .faces { height: 40px; }
    .tool { width: 42px; }
    .tool > .ic { width: 19px; height: 19px; }
    .pagename, .cgroup { height: 40px; }
    .pagename .t, .pgroup .path, .pal .foot { display: none; }
    .cgroup .half .ic { width: 19px; height: 19px; }
    .pal { --row: 58px; max-height: 100%; }
    .pal .bin { visibility: visible; }
    .pal .item.asking { padding-block: 10px; }
    .pal .item.asking .text { grid-column: 2 / -1; }
    .pal .item.asking .ask { grid-column: 2 / -1; grid-row: 2; margin-top: 8px; }
    .pal .item.asking.flat .text, .pal .item.asking.flat .ask { grid-column: 1 / -1; }
    .pal .ask button { height: 36px; padding: 0 16px; }
    .grip { height: 40px; width: 16px; flex: none; }
    .toolbar .sep { margin: 0 1px; }
    .faces { padding: 0 2px; }
    .status .state { display: none; }
    .toolbar { padding: 6px; border-radius: 16px; }
    .menu { width: min(300px, calc(100vw - 24px)); padding: 6px; border-radius: 16px; }
    .menu button { height: 46px; gap: 14px; padding: 0 14px; border-radius: 11px; font-size: 15px; }
    .menu .ic { width: 18px; height: 18px; }
    .menu button.site .ic:last-child { width: 16px; height: 16px; }
    .citem { padding: 10px 8px; font-size: 14.5px; }
    .tabs button { height: 32px; font-size: 13px; }
    .sheet { font-size: 15px; }
    .sheet .hb { width: 38px; height: 38px; border-radius: 10px; }
    .sheet .hb .ic { width: 18px; height: 18px; }
    .sheet .who { font-size: 13.5px; }
    .sheet { --avatar: 22px; --avatar-gap: 10px; }
    .sheet .av { font-size: 11.5px; }
    .sheet .msg { -webkit-tap-highlight-color: transparent; }
    textarea, input.name { font-size: 16px; }
    .btn { height: 38px; padding: 0 14px; font-size: 14px; border-radius: 10px; }
    .split .btn:first-child { border-radius: 10px 0 0 10px; }
    .split .caret { width: 38px; border-radius: 0 10px 10px 0; }
    .btn.sm, .mini { height: 32px; font-size: 13px; }
    .splitmenu { width: min(300px, calc(100vw - 60px)); }
    .splitmenu button { padding: 11px 10px; font-size: 14.5px; }
    .pill .sub { display: none; }
    .home-top { padding: 18px 20px; }
    .home-main { padding: 2vh 12px 32px; }
    .pal.page { max-height: calc(98vh - 91px); }
    .pal.page .controls { flex-direction: column; align-items: stretch; }
    .pal.page .seg button { flex: 1; justify-content: center; }
    .pal.page .sub .file { display: none; }
    .blank { height: 290px; }
    .blank-lines { padding: 26px 22px; }
    .blank-pin { left: 22px; top: 92px; }
    .blank-note { left: 22px; right: 22px; top: 130px; width: auto; }
`;

export const SHADOW = `${BASE}
  @media (max-width: 640px), (pointer: coarse) {
${PHONE}  }
`;

export const PHONE_SHADOW = `${BASE}${PHONE}`;
