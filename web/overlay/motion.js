const STARTS = ['animationstart', 'animationiteration', 'transitionrun'];
const ENDS = ['animationend', 'animationcancel', 'transitionend', 'transitioncancel'];
const LISTEN = { capture: true, passive: true };

const keyOf = ({ animationName, propertyName, pseudoElement }) =>
  JSON.stringify([animationName, propertyName, pseudoElement]);

function doesRepeatForever({ target, animationName, pseudoElement }) {
  const style = target.ownerDocument.defaultView.getComputedStyle(target, pseudoElement);
  const names = style.animationName.split(', ');
  const counts = style.animationIterationCount.split(', ');
  const at = names.lastIndexOf(CSS.escape(animationName));
  return at !== -1 && counts[at % counts.length] === 'infinite';
}

const willEndByItself = (event) => event.animationName === undefined || !doesRepeatForever(event);

export function watchMotion(onChange) {
  const moving = new Map();
  let starts = 0;

  function onStart(event) {
    const kinds = moving.get(event.target) ?? new Map();
    const key = keyOf(event);
    if (!kinds.has(key)) {
      starts += 1;
      kinds.set(key, { order: starts, isEnding: willEndByItself(event) });
      moving.set(event.target, kinds);
    }
    onChange();
  }

  function onEnd(event) {
    const kinds = moving.get(event.target);
    kinds?.delete(keyOf(event));
    if (kinds?.size === 0) {
      moving.delete(event.target);
    }
    onChange();
  }

  function running() {
    for (const element of moving.keys()) {
      if (!element.isConnected) {
        moving.delete(element);
      }
    }
    return moving;
  }

  function watch(doc) {
    for (const type of STARTS) {
      doc.addEventListener(type, onStart, LISTEN);
    }
    for (const type of ENDS) {
      doc.addEventListener(type, onEnd, LISTEN);
    }
  }

  return {
    watch,
    mark: () => starts,
    isAnyRunning: () => running().size > 0,
    isAnyEndingSince: (order) =>
      running()
        .values()
        .some((kinds) => kinds.values().some((kind) => kind.isEnding && kind.order > order)),
  };
}
