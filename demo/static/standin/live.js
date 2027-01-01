// In place of the comment layer's live connection to its server: news from the stand-in.
const listeners = new Set();

export function tell(event) {
  for (const listener of listeners) {
    listener(event);
  }
}

export function listen(_url, onEvent) {
  listeners.add(onEvent);
  onEvent('comments');
  return () => listeners.delete(onEvent);
}
