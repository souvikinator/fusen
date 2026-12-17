import { html, render } from '/_fusen/vendor/htm-preact.js';
import { SCENES, stillOf } from './demo/scenes.js';
import { SmallStage, Stage } from './demo/stage.js';

const isStill = matchMedia('(prefers-reduced-motion: reduce)').matches;
const scenes = isStill ? SCENES.map((scene) => stillOf(scene)) : SCENES;

function sceneOf(chapter) {
  const index = scenes.findIndex((scene) => scene.key === chapter.dataset.scene);
  if (index === -1) {
    throw new Error(`no scene called "${chapter.dataset.scene}"`);
  }
  return index;
}

const cssNumber = (element, name) => Number(getComputedStyle(element).getPropertyValue(name));

function oncePerFrame(update) {
  let isQueued = false;
  return () => {
    if (isQueued) {
      return;
    }
    isQueued = true;
    requestAnimationFrame(() => {
      isQueued = false;
      update();
    });
  };
}

const easeOut = (progress) => 1 - (1 - progress) ** 3;

const BOTTOM_GAP = 24;

function playTheStory(wide) {
  const story = document.querySelector('.story');
  const stage = document.querySelector('.stage');
  const chapters = [...document.querySelectorAll('.chapter')];
  let shown = chapters[0];
  let slide = { distance: 1, offset: 0 };

  function show(chapter) {
    shown = chapter;
    for (const other of chapters) {
      other.classList.toggle('is-active', other === chapter);
    }
    render(html`<${Stage} scenes=${scenes} index=${sceneOf(chapter)} />`, stage);
  }

  function fit() {
    const screen = stage.querySelector('.stage-screen');
    const around = stage.offsetHeight - screen.offsetHeight;
    const room = innerHeight - cssNumber(stage, '--stage-top') - around - BOTTOM_GAP;
    const zoom = Math.min(
      1,
      room / cssNumber(stage, '--screen-height'),
      screen.clientWidth / cssNumber(stage, '--screen-width'),
    );
    stage.style.setProperty('--zoom', zoom.toFixed(3));
  }

  function measure() {
    const column = stage.parentElement.getBoundingClientRect();
    const frame = story.getBoundingClientRect();
    slide = {
      distance: Math.max(1, frame.top + scrollY - cssNumber(stage, '--stage-top')),
      offset: frame.left + frame.width / 2 - (column.left + column.width / 2),
    };
  }

  function place() {
    const docked = isStill ? 1 : Math.min(1, scrollY / slide.distance);
    stage.style.translate = `${(1 - easeOut(docked)) * slide.offset}px 0`;
    story.style.setProperty('--chapters', String(Math.max(0, (docked - 0.7) / 0.3)));
  }

  function layOut() {
    if (!wide.matches) {
      return;
    }
    show(shown);
    fit();
    measure();
    place();
  }

  const middle = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting && wide.matches) {
          show(entry.target);
        }
      }
    },
    { rootMargin: '-50% 0px' },
  );
  for (const chapter of chapters) {
    middle.observe(chapter);
  }

  const placeSoon = oncePerFrame(place);
  addEventListener('scroll', () => wide.matches && placeSoon(), { passive: true });
  addEventListener('resize', layOut);
  wide.addEventListener('change', layOut);
  layOut();
}

function drawSmallStage(slot, isPlaying) {
  const scene = scenes[sceneOf(slot.closest('.chapter'))];
  render(html`<${SmallStage} scene=${scene} isPlaying=${isPlaying} />`, slot);
}

function playSmallStages() {
  const inView = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) {
          continue;
        }
        inView.unobserve(entry.target);
        drawSmallStage(entry.target, true);
      }
    },
    { threshold: 0.6 },
  );
  for (const slot of document.querySelectorAll('.small-stage')) {
    drawSmallStage(slot, false);
    inView.observe(slot);
  }
}

const COPY_LABEL_FOR = 1600;

function wireInstallBox(box) {
  const choices = [...box.querySelectorAll('[data-choice]')];
  const panes = [...box.querySelectorAll('[data-pane]')];
  for (const choice of choices) {
    choice.addEventListener('click', () => {
      for (const other of choices) {
        other.setAttribute('aria-pressed', String(other === choice));
      }
      for (const pane of panes) {
        pane.hidden = pane.dataset.pane !== choice.dataset.choice;
      }
    });
  }
  const copy = box.querySelector('.copy');
  copy.addEventListener('click', async () => {
    const pane = panes.find((candidate) => !candidate.hidden);
    try {
      await navigator.clipboard.writeText(pane.textContent.trim());
      copy.textContent = 'Copied';
    } catch {
      copy.textContent = 'Copy blocked';
    }
    setTimeout(() => {
      copy.textContent = 'Copy';
    }, COPY_LABEL_FOR);
  });
}

playTheStory(matchMedia('(min-width: 1000px)'));
playSmallStages();
for (const box of document.querySelectorAll('.install')) {
  wireInstallBox(box);
}
