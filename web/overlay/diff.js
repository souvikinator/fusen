const ALONE = -1;
const START = Symbol('start');
const END = Symbol('end');

const placesByKey = (keys, places) => Map.groupBy(places, (place) => keys[place]);

// The places without a pair from this one on, until the next pair.
function aloneFrom(pairs, place, step) {
  const alone = [];
  for (let next = place; pairs[next] === ALONE; next += step) {
    alone.push(next);
  }
  return alone;
}

// Pairs the parts of two versions of a page by Paul Heckel's method (1978): what is there once in both is the same part,
// and so are equal neighbours of the same part. How long it takes depends on how many parts there are, not on how many
// of them changed.
class Pairs {
  constructor(previous, current) {
    // Both versions start and end the same, so every other part is between two pairs.
    this.previous = [START, ...previous, END];
    this.current = [START, ...current, END];
    this.toCurrent = new Int32Array(this.previous.length).fill(ALONE);
    this.toPrevious = new Int32Array(this.current.length).fill(ALONE);
  }

  pairIfEqual(before, now) {
    const areAlone = this.toCurrent[before] === ALONE && this.toPrevious[now] === ALONE;
    if (!areAlone || this.previous[before] !== this.current[now]) {
      return;
    }
    this.toCurrent[before] = now;
    this.toPrevious[now] = before;
  }

  pairInOrder(before, now) {
    for (const [position, place] of now.slice(0, before.length).entries()) {
      this.pairIfEqual(before[position], place);
    }
  }

  pairOnlyOnes() {
    const before = placesByKey(this.previous, this.previous.keys());
    for (const [key, now] of placesByKey(this.current, this.current.keys())) {
      if (now.length === 1 && before.get(key)?.length === 1) {
        this.pairInOrder(before.get(key), now);
      }
    }
  }

  pairNeighbours() {
    for (let now = 1; now < this.current.length; now += 1) {
      this.pairNextTo(now - 1, 1);
    }
    for (let now = this.current.length - 2; now >= 0; now -= 1) {
      this.pairNextTo(now + 1, -1);
    }
  }

  pairNextTo(now, step) {
    if (this.toPrevious[now] !== ALONE) {
      this.pairIfEqual(this.toPrevious[now] + step, now + step);
    }
  }

  pairTheRest() {
    let last = 0;
    for (const now of this.current.keys()) {
      if (this.toPrevious[now] === ALONE) {
        continue;
      }
      if (now - last > 1) {
        this.pairBetween(last, now);
      }
      last = now;
    }
  }

  // As many parts as before: each is the one in its place. Otherwise only how many there are of each tells which are new.
  pairBetween(first, last) {
    const before = this.previousBetween(first, last);
    const now = aloneFrom(this.toPrevious, first + 1, 1);
    if (before.length === now.length) {
      this.pairInOrder(before, now);
      return;
    }
    const beforeByKey = placesByKey(this.previous, before);
    for (const [key, places] of placesByKey(this.current, now)) {
      this.pairInOrder(beforeByKey.get(key) ?? [], places);
    }
  }

  // What was next to both, which is the same stretch twice unless something moved.
  previousBetween(first, last) {
    const after = aloneFrom(this.toCurrent, this.toPrevious[first] + 1, 1);
    const before = aloneFrom(this.toCurrent, this.toPrevious[last] - 1, -1).toReversed();
    const isSameStretch = after[0] === before[0];
    return isSameStretch ? after : [...after, ...before];
  }
}

export function newPositions(previous, current) {
  const pairs = new Pairs(previous, current);
  pairs.pairOnlyOnes();
  pairs.pairNeighbours();
  pairs.pairTheRest();
  // One place further on, because START comes first.
  return current
    .keys()
    .filter((position) => pairs.toPrevious[position + 1] === ALONE)
    .toArray();
}
