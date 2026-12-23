// Shows content the page hides, so a comment picked from the list can open on its target. It follows
// the HTML "ancestor revealing algorithm" the browser runs for find-in-page and #fragment links, and
// adds ARIA tabs: a tab whose aria-controls (or a panel whose aria-labelledby) names the hidden panel.
// Tabs that declare neither are left alone, since nothing says which tab holds the panel.

const containerOf = (node) => node.parentElement ?? node.ownerDocument.defaultView?.frameElement ?? null;

// Outermost first, the order a person would click through.
function ancestorsOf(element) {
  const chain = [];
  for (let node = containerOf(element); node; node = containerOf(node)) {
    chain.unshift(node);
  }
  return chain;
}

function tabFor(panel) {
  const doc = panel.ownerDocument;
  const controller = panel.id ? doc.querySelector(`[role="tab"][aria-controls~="${CSS.escape(panel.id)}"]`) : null;
  if (controller) {
    return controller;
  }
  const labels = (panel.getAttribute('aria-labelledby') ?? '').split(/\s+/).filter(Boolean);
  return labels.map((id) => doc.querySelector(`[role="tab"]#${CSS.escape(id)}`)).find(Boolean) ?? null;
}

function isSummaryOf(details, node) {
  const summary = details.querySelector(':scope > summary');
  return summary !== null && summary.contains(node);
}

function reveal(element, inner) {
  if (element.hidden === 'until-found') {
    element.dispatchEvent(new Event('beforematch', { bubbles: true }));
    element.hidden = false;
  }
  // A closed <details> that is the target itself shows its summary, so it stays as it is.
  if (inner && element.localName === 'details' && !element.open && !isSummaryOf(element, inner)) {
    element.open = true;
  }
  if (element.getAttribute('role') === 'tabpanel' && !element.checkVisibility()) {
    tabFor(element)?.click();
  }
}

export function revealElement(element) {
  const chain = [...ancestorsOf(element), element];
  for (const [at, node] of chain.entries()) {
    reveal(node, chain[at + 1]);
  }
}
