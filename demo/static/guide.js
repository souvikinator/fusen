import { wireCopy } from './copy.js';
import { say } from './say.js';
import { standIn } from './standin/api.js';

const [PINNED, ASKED, READ, SHARED] = [0, 1, 2, 3];
const MOVES_ON_AFTER = 700;

const narrow = matchMedia('(width < 1100px)');
const isStill = matchMedia('(prefers-reduced-motion: reduce)').matches;
const pageFrame = document.querySelector('#fusen-page');

// The guide ticks a step off when the visitor did it, whether or not they were reading along.
class Guide {
  #panel = document.querySelector('.guide');
  #pill = document.querySelector('.folded');
  #steps = [...this.#panel.querySelectorAll('.step')];
  #done = new Set();
  #shown = 0;

  constructor() {
    for (const [position, step] of this.#steps.entries()) {
      step.querySelector('video').controls = isStill;
      step.querySelector('.row').addEventListener('click', () => this.#show(position === this.#shown ? -1 : position));
    }
    this.#panel.querySelector('.fold').addEventListener('click', () => this.fold(true));
    this.#pill.querySelector('button').addEventListener('click', () => this.fold(false));
    const prompt = this.#panel.querySelector('[data-copy]');
    wireCopy(prompt, () => say(prompt.dataset.counts));
  }

  #next() {
    return this.#steps.findIndex((_, position) => !this.#done.has(position));
  }

  #show(position) {
    this.#shown = position;
    this.#draw();
  }

  #draw() {
    const next = this.#next();
    for (const count of document.querySelectorAll('.count')) {
      count.textContent = `${this.#done.size} of ${this.#steps.length}`;
    }
    const name = next === -1 ? 'All done' : this.#steps[next].querySelector('.row').textContent;
    this.#pill.querySelector('.at').textContent = name;
    this.#panel.classList.toggle('finished', next === -1);
    for (const [position, step] of this.#steps.entries()) {
      this.#drawStep(step, position);
    }
  }

  #drawStep(step, position) {
    const isOpen = position === this.#shown;
    step.classList.toggle('done', this.#done.has(position));
    step.classList.toggle('open', isOpen);
    step.querySelector('.row').setAttribute('aria-expanded', String(isOpen));
    const clip = step.querySelector('video');
    if (isOpen && !isStill && !this.#panel.hidden) {
      void clip.play();
    } else {
      clip.pause();
    }
  }

  has(position) {
    return this.#done.has(position);
  }

  contains(element) {
    return this.#panel.contains(element) || this.#pill.contains(element);
  }

  finish(position) {
    this.#done.add(position);
    say(this.#steps[position].dataset.counts);
    this.#draw();
    setTimeout(() => this.#show(this.#next()), MOVES_ON_AFTER);
  }

  fold(isFolded) {
    this.#panel.hidden = isFolded;
    this.#pill.hidden = !isFolded;
    this.#draw();
  }
}

const guide = new Guide();

function did(position) {
  if (guide.has(position)) {
    return;
  }
  guide.finish(position);
  if (position === SHARED) {
    void standIn.letVisitorIn();
  }
}

// The page tells the comment layer about a pin before anything is written.
addEventListener('message', ({ source, data }) => {
  if (source === pageFrame.contentWindow && data?.fusen === 'pin') {
    did(PINNED);
  }
});
standIn.addEventListener('asked', () => did(ASKED));

const layer = document.querySelector('fusen-root').shadowRoot;
new MutationObserver(() => {
  if (guide.has(ASKED) && layer.querySelector('.pop, .sheet')?.querySelector('.av.agent')) {
    did(READ);
  }
  if (layer.querySelector('.panel')) {
    did(SHARED);
  }
}).observe(layer, { childList: true, subtree: true });

// On a narrow screen the open guide is over the report, so it makes way for the toolbar.
addEventListener('click', ({ target }) => {
  if (narrow.matches && !guide.contains(target)) {
    guide.fold(true);
  }
});

guide.fold(narrow.matches);
