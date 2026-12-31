import { wireCopy } from './copy.js';

const copyButton = document.querySelector('#copy-button').content.firstElementChild;

for (const block of document.querySelectorAll('.doc .highlight')) {
  const button = copyButton.cloneNode(true);
  button.dataset.copy = block.querySelector('code').textContent.trimEnd();
  block.append(button);
  wireCopy(button);
}
