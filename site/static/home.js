import { html, render } from '/_fusen/vendor/htm-preact.js';
import { wireCopy } from './copy.js';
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

// Tells visits.js what the visitor did. It decides whether that is counted.
function say(what) {
  document.dispatchEvent(new CustomEvent('visitor-did', { detail: what }));
}

// How long the agents row stays on each agent before it moves to the next.
const REST_FOR = 2600;
// A scroll position comes in fractions of a pixel, so the row counts as being on an agent from a pixel away.
const ON_WITHIN = 1;

// The agents row is a carousel: every few seconds it slides on by one agent, and it never runs out, because a second
// copy of the agents follows the first and the row steps back by one copy's width where the two look the same. It
// rests while it is off screen or while the visitor points at its section or has the keyboard in it, and its arrows
// move it by hand.
function wireCarousel(section) {
  const rail = section.querySelector('.rail');
  const arrows = section.querySelector('.arrows');
  const agents = [...rail.children];
  for (const agent of agents) {
    const copy = agent.cloneNode(true);
    copy.setAttribute('aria-hidden', 'true');
    for (const button of copy.querySelectorAll('button')) {
      button.tabIndex = -1;
    }
    rail.append(copy);
  }
  const cards = [...rail.children];
  const behavior = isStill ? 'auto' : 'smooth';

  // The slide under way: where the row left and where it is going.
  let trip = { from: 0, to: 0 };

  const slide = (direction) => {
    // A slide still under way is finished at once, so pressing an arrow twice moves the row by two agents.
    const isUnderWay = (trip.from - rail.scrollLeft) * (rail.scrollLeft - trip.to) > 0;
    if (isUnderWay) {
      rail.scrollLeft = trip.to;
    }
    // The agents are measured from the rail, so the second copy starts exactly one lap in.
    const lap = cards[agents.length].offsetLeft;
    if (direction > 0 && rail.scrollLeft >= lap - ON_WITHIN) {
      rail.scrollLeft -= lap;
    }
    if (direction < 0 && rail.scrollLeft <= ON_WITHIN) {
      rail.scrollLeft += lap;
    }
    const from = rail.scrollLeft;
    const next =
      direction > 0
        ? cards.find((card) => card.offsetLeft > from + ON_WITHIN)
        : cards.findLast((card) => card.offsetLeft < from - ON_WITHIN);
    trip = { from, to: next.offsetLeft };
    rail.scrollTo({ left: trip.to, behavior });
  };

  // Why the row is standing still now. It moves by itself only when there is no reason left.
  const reasons = new Set(['offscreen']);
  let timer;
  const rest = (reason, isResting) => {
    if (isResting) {
      reasons.add(reason);
    } else {
      reasons.delete(reason);
    }
    clearInterval(timer);
    if (!isStill && reasons.size === 0) {
      timer = setInterval(() => slide(1), REST_FOR);
    }
  };

  new IntersectionObserver(([entry]) => rest('offscreen', !entry.isIntersecting), { threshold: 0.6 }).observe(rail);
  document.addEventListener('visibilitychange', () => rest('hidden', document.hidden));
  section.addEventListener('pointerenter', () => rest('pointed', true));
  section.addEventListener('pointerleave', () => rest('pointed', false));
  section.addEventListener('focusin', () => rest('focused', true));
  section.addEventListener('focusout', () => rest('focused', false));
  for (const arrow of arrows.querySelectorAll('button')) {
    arrow.addEventListener('click', () => slide(Number(arrow.dataset.slide)));
  }
  arrows.hidden = false;
}

// Until the film plays, and again once it ends, its cover is in front of it. While it plays it has the browser's own
// controls.
function wireIntro(figure) {
  const video = figure.querySelector('.intro-film');
  const start = figure.querySelector('.intro-play');
  const setPlaying = (isPlaying) => {
    start.hidden = isPlaying;
    video.controls = isPlaying;
  };
  start.addEventListener('click', async () => {
    setPlaying(true);
    video.focus();
    await video.play();
    say('play_film');
  });
  video.addEventListener('ended', () => setPlaying(false));
  setPlaying(false);
}

// Picking an agent puts it at the end of the install command, which then connects that one without asking, and says what
// to do next. Picking it again takes it back.
function wireAgentPicker(setup) {
  const command = setup.querySelector('.run');
  const line = command.querySelector('.line');
  const note = setup.querySelector(':scope .after p');
  const chips = [...setup.querySelectorAll('.chip')];
  const forAny = { command: command.dataset.copy, note: note.textContent };
  const picked = document.createElement('i');

  const pick = (agent) => {
    for (const chip of chips) {
      chip.setAttribute('aria-pressed', String(chip === agent));
    }
    picked.textContent = agent ? ` -s -- ${agent.dataset.agent}` : '';
    line.replaceChildren(forAny.command, picked);
    command.dataset.copy = line.textContent;
    note.textContent = agent ? agent.dataset.next : forAny.note;
  };
  for (const chip of chips) {
    chip.addEventListener('click', () => pick(chip.getAttribute('aria-pressed') === 'true' ? null : chip));
  }
}

playTheStory(matchMedia('(min-width: 1000px)'));
playSmallStages();
// The carousel comes first: it adds copies of the agents, and their copy buttons work like the others.
wireCarousel(document.querySelector('.agents-sec'));
for (const button of document.querySelectorAll('[data-copy]')) {
  wireCopy(button, () => say(button.dataset.counts));
}
wireIntro(document.querySelector('.intro'));
wireAgentPicker(document.querySelector('.setup'));
