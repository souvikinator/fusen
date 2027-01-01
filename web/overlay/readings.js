import { useEffect, useMemo, useState } from '/_fusen/vendor/htm-preact.js';
import { IS_ON_LINK, PAGE_API, request } from './api.js';
import { piecesIfNamed } from './reading.js';
import { piecesOfSource } from './sources.js';
import { ERROR_TOAST_MS } from './util.js';

// What a place lies in, by name: a saved reading's id, or the source whose file gives it with the reading's fingerprint.
export const readingIdOf = (place) => place.reading ?? `${place.source}:${place.file}`;

// A reading never changes, so each is got once for as long as the tab lives. One that cannot be had is null.
const fetched = new Map();
const asked = new Map();

const readingAt = async ({ reading, source, file }) =>
  reading ? request('GET', `${PAGE_API}/readings/${reading}`) : piecesIfNamed(await piecesOfSource(source), file);

async function fetchReading(id, place) {
  try {
    fetched.set(id, await readingAt(place));
  } catch (error) {
    asked.delete(id);
    throw error;
  }
}

function askFor(id, place) {
  if (!asked.has(id)) {
    asked.set(id, fetchReading(id, place));
  }
  return asked.get(id);
}

// Only what has to be fetched: saved readings, and, on the laptop, the files of places that name another state than the
// one the tab shows. The page reads the file of the state it shows for itself, and a link is given no file.
const isFetched = ({ reading, source }, shown) =>
  Boolean(reading) || (!IS_ON_LINK && shown !== null && source !== shown);

// useReadings gives the pieces of the readings these places lie in by id, leaving out those that cannot be had, or null
// while they are not all here yet. A reading that could not be fetched is asked for again when places is another list,
// which it is each time the page's view is loaded.
export function useReadings(places, shown, flash) {
  const [arrivals, setArrivals] = useState(0);
  const named = useMemo(
    () => new Map(places.filter((place) => isFetched(place, shown)).map((place) => [readingIdOf(place), place])),
    [places, shown],
  );
  useEffect(() => {
    const missing = [...named].filter(([id]) => !fetched.has(id));
    if (missing.length === 0) {
      return;
    }
    const fetchThem = async () => {
      try {
        await Promise.all(missing.map(([id, place]) => askFor(id, place)));
        setArrivals((count) => count + 1);
      } catch (error) {
        flash(`Couldn't load where the pins are: ${error.message}`, ERROR_TOAST_MS);
      }
    };
    void fetchThem();
  }, [named, flash]);
  return useMemo(() => {
    const ids = named.keys().toArray();
    const isWaiting = ids.some((id) => !fetched.has(id));
    return isWaiting
      ? null
      : Object.fromEntries(ids.filter((id) => fetched.get(id)).map((id) => [id, fetched.get(id)]));
  }, [named, arrivals]);
}
