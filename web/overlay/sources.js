// The page's file in a state that places name, and what a place sends and gets by it. A reading the file gives is
// neither sent nor saved: it is read from the file again.
import { fetchFile, IS_ON_LINK, OTHER_SOURCE, PAGE_API } from './api.js';
import { asTravelling, checkOfCopy, fingerprintOf, piecesOfFile } from './reading.js';

// A source never changes, so the pieces of each one's file are got once for as long as the tab lives.
const got = new Map();

async function fetchPieces(source) {
  try {
    const file = await fetchFile(`${PAGE_API}/sources/${source}`);
    return piecesOfFile(await file.text());
  } catch (error) {
    got.delete(source);
    if (error.status === 404) {
      return null;
    }
    throw error;
  }
}

// The pieces the file of source gives, or null when the server has no such source. Only the laptop is asked.
export function piecesOfSource(source) {
  if (!got.has(source)) {
    got.set(source, fetchPieces(source));
  }
  return got.get(source);
}

// The check of a state of the page's source: the laptop makes it from the state's file, and a link has the one that came
// with its copy. There may be none.
async function checkOf(source, copy) {
  if (IS_ON_LINK) {
    return checkOfCopy(copy, source);
  }
  const pieces = await piecesOfSource(source);
  return pieces && fingerprintOf(pieces);
}

export const travellingFor = async (source, reading, copy) => asTravelling(reading, await checkOf(source, copy));

// What a publish says of the state the tab shows, for the copy to carry. source is null while no page shows.
export async function checkToPublish(source) {
  const file = source && (await checkOf(source));
  return file ? { source, file } : undefined;
}

// sendPlaced sends a comment with what its thing lies in: the name of the file's reading where that is it, and the
// reading otherwise, also when the file was edited since the tab read it. A reading too long to save is not sent, and
// the comment goes without a place. copy is what a link was told of its copy.
export async function sendPlaced(send, { place, reading }, copy) {
  const named = place && (await travellingFor(place.source, reading, copy));
  if (named?.file) {
    try {
      return await send({ place: { ...place, file: named.file } });
    } catch (error) {
      if (error.code !== OTHER_SOURCE) {
        throw error;
      }
    }
  }
  const sent = place && asTravelling(reading);
  return send(sent ? { place, ...sent } : {});
}
