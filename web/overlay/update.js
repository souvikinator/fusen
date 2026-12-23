import { html, useCallback, useEffect, useRef, useState } from '/_fusen/vendor/htm-preact.js';
import { request, UnreachableError } from './api.js';
import { heardVersion, updateNews, updateOutcome } from './state.js';
import { ERROR_TOAST_MS } from './util.js';

const POLL_MS = 2000;

const RELOAD_TOAST = {
  text: 'fusen was updated',
  action: { label: 'Reload', run: () => location.reload() },
};

const UPDATING_TOAST = { text: 'fusen is updating…', isBusy: true };

export function updateToastOf({ own, isReplaced, serverLost }) {
  const news = updateNews({ own, isReplaced, serverLost });
  return news && { own, updated: RELOAD_TOAST, updating: UPDATING_TOAST }[news];
}

export function useServerVersion() {
  const first = useRef(null);
  const [isChanged, setChanged] = useState(false);
  const hear = useCallback((version) => {
    const heard = heardVersion(first.current, version);
    first.current = heard.first;
    setChanged(heard.isNew);
  }, []);
  return { isChanged, hear };
}

const sleep = (ms) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

async function readUpdate() {
  try {
    const { update } = await request('GET', '/api/overview');
    return update;
  } catch (error) {
    const isRestarting = error instanceof UnreachableError;
    if (isRestarting) {
      return null;
    }
    throw error;
  }
}

async function watchUpdate(run, signal) {
  while (!signal.aborted) {
    await sleep(POLL_MS);
    const update = await readUpdate();
    if (update === null || signal.aborted) {
      continue;
    }
    const outcome = updateOutcome(update, run.from);
    if (outcome !== 'running') {
      return { outcome, update };
    }
  }
  return null;
}

function failureOf(run, update) {
  const { step, error } = update.status;
  return { from: run.from, to: run.to, step, error, log: update.log, isTold: false };
}

function useWatch(run, { onEnded, onLost }) {
  useEffect(() => {
    const stop = new AbortController();
    const follow = async () => {
      try {
        onEnded(await watchUpdate(run, stop.signal));
      } catch (error) {
        onLost(error);
      }
    };
    if (run !== null) {
      void follow();
    }
    return () => stop.abort();
  }, [run, onEnded, onLost]);
}

export function useUpdate({ info, isReplaced, serverLost, flash, onDetails }) {
  const [run, setRun] = useState(null);
  const [failure, setFailure] = useState(null);
  const onEnded = useCallback(
    (ended) => {
      if (ended === null) {
        return;
      }
      setRun(null);
      if (ended.outcome === 'failed') {
        setFailure(failureOf(run, ended.update));
      }
    },
    [run],
  );
  const onLost = useCallback(
    (error) => {
      setRun(null);
      flash(`Couldn't follow the update: ${error.message}`, ERROR_TOAST_MS);
    },
    [flash],
  );
  // A fusen that didn't come back is asked again once the tab reaches it.
  useWatch(serverLost === 'stopped' ? null : run, { onEnded, onLost });

  const start = useCallback(async () => {
    try {
      const { to } = await request('POST', '/api/update');
      setFailure(null);
      setRun({ from: info.current, to });
    } catch (error) {
      flash(`Couldn't update fusen: ${error.message}`, ERROR_TOAST_MS);
    }
  }, [info, flash]);

  const showDetails = useCallback(() => {
    setFailure((current) => ({ ...current, isTold: true }));
    onDetails();
  }, [onDetails]);

  let toast = null;
  if (run !== null) {
    toast = { text: `Updating fusen to ${run.to}…`, isBusy: true };
  } else if (failure?.isTold === false) {
    toast = {
      text: `Update failed. fusen ${failure.from} is back as it was.`,
      tone: 'bad',
      action: { label: 'Details', run: showDetails },
    };
  }
  return { canUpdate: info?.available === true && run === null && !isReplaced, failure, toast, start };
}

export function UpdateCard({ info, onNotNow, onUpdate }) {
  return html`
    <div class="card updatecard" role="dialog" aria-label="Update fusen">
      <h3>Update fusen to ${info.latest}</h3>
      <p class="sub">You have ${info.current}. This takes about a minute.</p>
      <ul>
        <li><span>fusen itself, at <code>${info.program}</code></span></li>
        <li><span>The agent hooks fusen set up</span></li>
        ${info.worker !== '' && html`<li><span>Your Worker, <code>${info.worker}</code></span></li>`}
        <li><span>A restart. Open pages reconnect by themselves.</span></li>
      </ul>
      <div class="acts">
        <button class="btn ghost" onClick=${onNotNow}>Not now</button>
        <button class="btn ink" onClick=${onUpdate}>Update</button>
      </div>
    </div>
  `;
}

export function UpdateDetails({ failure, onClose }) {
  return html`
    <div class="card updatecard" role="dialog" aria-label="Update failed">
      <h3>Update to ${failure.to} failed</h3>
      <p class="sub">fusen ${failure.from} is back as it was.</p>
      <ul>
        <li><span>Failed step: ${failure.step}</span></li>
        <li><span>Error: ${failure.error}</span></li>
        <li><span>Log file: <code>${failure.log}</code></span></li>
      </ul>
      <div class="acts"><button class="btn ink" onClick=${onClose}>Close</button></div>
    </div>
  `;
}
