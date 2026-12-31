// What fusen does to a page it opens, done here in the browser. The edits the agent made are in the file by then, and
// fusen's own server adds the probe.
const edited = new Set(frameElement?.dataset.edited?.split(' '));

for (const part of document.querySelectorAll('[data-part]')) {
  const ready = part.querySelector('template');
  if (!edited.has(part.dataset.part)) {
    continue;
  }
  if ('rewrites' in ready.dataset) {
    part.replaceChildren(ready.content);
  } else {
    ready.replaceWith(ready.content);
  }
}

const probe = document.createElement('script');
probe.type = 'module';
probe.src = '/_fusen/overlay/probe.js';
Object.assign(probe.dataset, { fusenProbe: 'demo', fusenShell: location.origin });
document.body.append(probe);
