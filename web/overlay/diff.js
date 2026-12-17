export function newPositions(previous, current) {
  const remaining = new Map();
  for (const key of previous) {
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }
  const added = [];
  for (const [position, key] of current.entries()) {
    const count = remaining.get(key) ?? 0;
    if (count > 0) {
      remaining.set(key, count - 1);
    } else {
      added.push(position);
    }
  }
  return added;
}
