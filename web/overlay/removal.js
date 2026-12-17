import { html, useEffect, useRef, useState } from '/_fusen/vendor/htm-preact.js';
import { useOneAtATime } from './components.js';
import { Icon } from './icons.js';
import { deletionOf, markedBy, messagesOf, removalNote } from './state.js';

const isRow = (node) => node.classList?.contains('msg');

function useOnDocument(type, handler) {
  useEffect(() => {
    document.addEventListener(type, handler, { capture: true });
    return () => document.removeEventListener(type, handler, { capture: true });
  }, [type, handler]);
}

export function useRemoval({ thread, viewer, byTap, actions }) {
  const [askedId, setAskedId] = useState(null);
  const [pickedId, setPickedId] = useState(null);
  const [isBusy, setIsBusy] = useState(false);
  const opener = useRef(null);
  const plan = askedId === null ? null : deletionOf(thread, askedId, viewer);
  const marked = plan === null ? [] : markedBy(plan);
  const lastMarked = messagesOf(thread).findLast((comment) => marked.includes(comment.id));
  const cancel = () => {
    setAskedId(null);
    opener.current?.focus();
  };
  const send = useOneAtATime(async () => {
    setIsBusy(true);
    const isDone = await actions.remove(askedId, plan);
    setIsBusy(false);
    if (isDone) {
      setAskedId(null);
    }
  });
  useOnDocument('keydown', (event) => {
    if (plan === null || event.key !== 'Escape') {
      return;
    }
    event.stopPropagation();
    if (!isBusy) {
      cancel();
    }
  });
  useOnDocument('click', (event) => {
    if (pickedId !== null && event.composedPath().every((node) => !isRow(node))) {
      setPickedId(null);
    }
  });
  return {
    byTap,
    askedId,
    isBusy,
    note: plan && removalNote(thread, plan),
    confirmAfter: lastMarked?.id,
    canDelete: (id) => deletionOf(thread, id, viewer) !== null,
    isMarked: (id) => marked.includes(id),
    isPicked: (id) => pickedId === id,
    onTap: (event, id) => {
      const isChosen = byTap && !event.target.closest('button') && getSelection().toString() === '';
      if (isChosen && deletionOf(thread, id, viewer) !== null) {
        setPickedId(pickedId === id ? null : id);
      }
    },
    ask: (event, id) => {
      opener.current = event.currentTarget;
      setPickedId(null);
      setAskedId(id);
    },
    cancel,
    send,
  };
}

const TrashButton = ({ removal, id }) => html`
  <button class="mdel" aria-label="Delete message" onClick=${(event) => removal.ask(event, id)}><${Icon.trash} /></button>
`;

const TapDelete = ({ removal, id }) => html`
  <button class="btn ghost sm rowact" onClick=${(event) => removal.ask(event, id)}><${Icon.trash} />Delete</button>
`;

export function RowDelete({ removal, id }) {
  if (!removal.canDelete(id)) {
    return null;
  }
  if (!removal.byTap) {
    return html`<${TrashButton} removal=${removal} id=${id} />`;
  }
  return removal.isPicked(id) && html`<${TapDelete} removal=${removal} id=${id} />`;
}

export function RowConfirm({ removal }) {
  const cancel = useRef();
  useEffect(() => cancel.current.focus(), []);
  return html`
    <div class="confirm off rowconfirm">
      <span>${removal.note.text}</span>
      <span class="acts">
        <button class="btn ghost sm" ref=${cancel} disabled=${removal.isBusy} onClick=${removal.cancel}>Cancel</button>
        <button class="btn danger sm" disabled=${removal.isBusy} onClick=${removal.send}>${removal.isBusy ? 'Deleting…' : removal.note.yes}</button>
      </span>
    </div>
  `;
}
