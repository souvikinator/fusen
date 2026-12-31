const SAID_FOR = 1800;

// What a copy button shows: its icon, and its words when it has a label. With no words given, the label's own.
const COPY_STATES = {
  ready: { icon: '#copy' },
  copied: { icon: '#check', words: 'Copied. Now paste it' },
  blocked: { icon: '#blocked', words: 'Copy blocked' },
};

// The browser refuses the clipboard on a page that isn't served securely, or when the visitor has blocked it.
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return 'copied';
  } catch {
    return 'blocked';
  }
}

// A copy button puts its data-copy text on the clipboard and says for a moment how that went.
export function wireCopy(button, onCopied) {
  const label = button.querySelector('[data-label]');
  const icon = button.querySelector('use');
  const ownWords = label?.textContent;
  let timer;
  const show = (state) => {
    button.dataset.state = state;
    icon.setAttribute('href', COPY_STATES[state].icon);
    if (label) {
      label.textContent = COPY_STATES[state].words ?? ownWords;
    }
  };
  button.addEventListener('click', async () => {
    const state = await copyText(button.dataset.copy);
    clearTimeout(timer);
    show(state);
    if (state === 'copied') {
      onCopied?.();
    }
    timer = setTimeout(() => show('ready'), SAID_FOR);
  });
}
