const ALONE = -1;

// Finds which part of the previous list each part of the current one is, by Paul Heckel's method (1978): what is there
// once in both lists is the same part, and so are equal neighbours of the same part. Every step takes time by the length
// of the lists, however much has changed.
class Pairs {
  constructor(previous, current) {
    this.previous = previous;
    this.current = current;
    this.toCurrent = new Int32Array(previous.length).fill(ALONE);
    this.toPrevious = new Int32Array(current.length).fill(ALONE);
  }

  pairIfEqual(before, now) {
    const areFree = this.toCurrent[before] === ALONE && this.toPrevious[now] === ALONE;
    if (!areFree || this.previous[before] !== this.current[now]) {
      return;
    }
    this.toCurrent[before] = now;
    this.toPrevious[now] = before;
  }

  pairOnlyOnes() {
    const places = placesOfOnlyOnes(this.previous);
    for (const [key, now] of placesOfOnlyOnes(this.current)) {
      this.pairIfEqual(places.get(key), now);
    }
  }

  pairNeighbours() {
    this.pairIfEqual(0, 0);
    for (let now = 1; now < this.current.length; now += 1) {
      this.pairNextTo(now - 1, 1);
    }
    this.pairIfEqual(this.previous.length - 1, this.current.length - 1);
    for (let now = this.current.length - 2; now >= 0; now -= 1) {
      this.pairNextTo(now + 1, -1);
    }
  }

  pairNextTo(now, step) {
    if (this.toPrevious[now] !== ALONE) {
      this.pairIfEqual(this.toPrevious[now] + step, now + step);
    }
  }

  // What has no pair yet is compared with what had its place between the same neighbours.
  pairTheRest() {
    let start = 0;
    for (let end = 0; end <= this.current.length; end += 1) {
      if (this.toPrevious[end] === ALONE) {
        continue;
      }
      if (end > start) {
        this.pairStretch(start, end);
      }
      start = end + 1;
    }
  }

  // As many parts as before: each is the one in its place. Otherwise only how many there are of each tells which are new.
  pairStretch(start, end) {
    const candidates = this.previousBetween(start - 1, end);
    if (candidates.length === end - start) {
      for (const [offset, before] of candidates.entries()) {
        this.pairIfEqual(before, start + offset);
      }
      return;
    }
    const byKey = Map.groupBy(candidates.toReversed(), (before) => this.previous[before]);
    for (let now = start; now < end; now += 1) {
      this.pairIfEqual(byKey.get(this.current[now])?.pop(), now);
    }
  }

  // The previous parts without a pair after the first neighbour and before the last. That is one stretch, or two if the
  // neighbours stood apart.
  previousBetween(first, last) {
    const after = this.aloneFrom(first < 0 ? 0 : this.toPrevious[first] + 1, 1);
    const before = this.aloneFrom((this.toPrevious[last] ?? this.previous.length) - 1, -1).toReversed();
    return after[0] === before[0] ? after : [...after, ...before];
  }

  aloneFrom(place, step) {
    const alone = [];
    for (let before = place; this.toCurrent[before] === ALONE; before += step) {
      alone.push(before);
    }
    return alone;
  }
}

// Where each key is that the list has once. Any other has no place.
function placesOfOnlyOnes(keys) {
  const places = new Map();
  for (const [place, key] of keys.entries()) {
    places.set(key, places.has(key) ? undefined : place);
  }
  return places;
}

export function newPositions(previous, current) {
  const pairs = new Pairs(previous, current);
  pairs.pairOnlyOnes();
  pairs.pairNeighbours();
  pairs.pairTheRest();
  const added = [];
  for (const [now, before] of pairs.toPrevious.entries()) {
    if (before === ALONE) {
      added.push(now);
    }
  }
  return added;
}
