import { useEffect, useMemo, useState } from '/_fusen/vendor/htm-preact.js';
import { PAGE_API, request } from './api.js';
import { ERROR_TOAST_MS } from './util.js';

// A reading never changes, so each is fetched once for as long as the tab lives.
const fetched = new Map();
const asked = new Map();

async function fetchReading(id) {
  try {
    fetched.set(id, await request('GET', `${PAGE_API}/readings/${id}`));
  } catch (error) {
    asked.delete(id);
    throw error;
  }
}

function askFor(id) {
  if (!asked.has(id)) {
    asked.set(id, fetchReading(id));
  }
  return asked.get(id);
}

// useReadings gives the pieces of each of these readings by id, or null while they are not all here yet. A reading that
// could not be fetched is asked for again when ids is another list, which it is each time the page's view is loaded.
export function useReadings(ids, flash) {
  const [arrivals, setArrivals] = useState(0);
  useEffect(() => {
    const missing = ids.filter((id) => !fetched.has(id));
    if (missing.length === 0) {
      return;
    }
    const fetchThem = async () => {
      try {
        await Promise.all(missing.map((id) => askFor(id)));
        setArrivals((count) => count + 1);
      } catch (error) {
        flash(`Couldn't load where the pins are: ${error.message}`, ERROR_TOAST_MS);
      }
    };
    void fetchThem();
  }, [ids, flash]);
  return useMemo(
    () => (ids.every((id) => fetched.has(id)) ? Object.fromEntries(ids.map((id) => [id, fetched.get(id)])) : null),
    [ids, arrivals],
  );
}
