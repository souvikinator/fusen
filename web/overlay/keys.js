export const SHORTCUT_KEYS = ['c', 'v', 'p', 'escape'];

export const isTypingEvent = (event) =>
  event.composedPath().some((node) => ['TEXTAREA', 'INPUT', 'SELECT'].includes(node.tagName) || node.isContentEditable);
