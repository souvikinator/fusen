// Tells visits.js what the visitor did. It decides whether that is counted.
export function say(what) {
  document.dispatchEvent(new CustomEvent('visitor-did', { detail: what }));
}
