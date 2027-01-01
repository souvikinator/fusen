// The page's file in a state that places name, and what a place sends and gets by it. A reading the file gives is
// neither sent nor saved: it is read from the file again.
import { fetchFile, OTHER_SOURCE, PAGE_API } from './api.js';
import { asTravelling, piecesOfFile } from './reading.js';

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

// The pieces the file of source gives, or null when the server has no such source.
export function piecesOfSource(source) {
  if (!got.has(source)) {
    got.set(source, fetchPieces(source));
  }
  return got.get(source);
}

export const travellingFor = async (source, reading) => asTravelling(reading, await piecesOfSource(source));

// sendPlaced sends a comment with what its thing lies in: the name of the file's reading where that is it, and the
// reading otherwise, also when the file was edited since the tab read it.
export async function sendPlaced(send, { place, reading }) {
  if (!place) {
    return send({});
  }
  const { file } = await travellingFor(place.source, reading);
  if (file) {
    try {
      return await send({ place: { ...place, file } });
    } catch (error) {
      if (error.code !== OTHER_SOURCE) {
        throw error;
      }
    }
  }
  return send({ place, reading });
}
