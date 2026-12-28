import { watchMotion } from './motion.js';

const QUIET_FRAMES = 6;
const SETTLE_FRAMES = 240;
const INPUTS = ['pointermove', 'pointerdown', 'keydown', 'focusin'];
const CHANGES_IN_DOC = ['scroll', 'load', 'toggle'];
const CHANGES_IN_WINDOW = ['resize', 'load'];
const LISTEN = { capture: true, passive: true };
const CONTENT = { attributes: true, childList: true, characterData: true, subtree: true };

function listenIn(doc, { onInput, onChange, onContentChanged }) {
  const win = doc.defaultView;
  for (const type of INPUTS) {
    doc.addEventListener(type, onInput, LISTEN);
  }
  for (const type of CHANGES_IN_DOC) {
    doc.addEventListener(type, onChange, LISTEN);
  }
  for (const type of CHANGES_IN_WINDOW) {
    win.addEventListener(type, onChange);
  }
  doc.fonts.addEventListener('loadingdone', onChange);
  new win.ResizeObserver(onChange).observe(doc.body);
  const onMutations = (records) => {
    if (records.some((record) => record.type !== 'attributes')) {
      onContentChanged();
    }
    onChange();
  };
  new win.MutationObserver(onMutations).observe(doc.body, CONTENT);
}

export function followPage({ measure, onContentChanged }) {
  let waits = [];
  let stillFrames = 0;
  let last = null;
  let isFrameQueued = false;

  function queueFrame() {
    if (isFrameQueued) {
      return;
    }
    isFrameQueued = true;
    requestAnimationFrame(onFrame);
  }

  function wake() {
    stillFrames = 0;
    queueFrame();
  }

  function onChange() {
    for (const wait of waits) {
      wait.quietFrames = 0;
    }
    wake();
  }

  const motion = watchMotion(onChange);

  function endSettledWaits() {
    for (const wait of waits) {
      wait.quietFrames = motion.isAnyEndingSince(wait.since) ? 0 : wait.quietFrames + 1;
      wait.framesLeft -= 1;
    }
    const settled = waits.filter((wait) => wait.quietFrames >= QUIET_FRAMES || wait.framesLeft <= 0);
    waits = waits.filter((wait) => !settled.includes(wait));
    for (const wait of settled) {
      wait.resolve();
    }
  }

  function onFrame() {
    isFrameQueued = false;
    const now = measure();
    stillFrames = now === last && !motion.isAnyRunning() ? stillFrames + 1 : 0;
    last = now;
    endSettledWaits();
    if (stillFrames < QUIET_FRAMES || waits.length > 0) {
      queueFrame();
    }
  }

  function watch(doc) {
    listenIn(doc, { onInput: wake, onChange, onContentChanged });
    motion.watch(doc);
    onChange();
  }

  const settle = () =>
    new Promise((resolve) => {
      waits.push({ resolve, since: motion.mark(), quietFrames: 0, framesLeft: SETTLE_FRAMES });
      wake();
    });

  return { wake, watch, settle };
}
