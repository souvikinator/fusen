// In place of the comment layer's requests to its server: the same api.js, answered by the stand-in.
import { PAGE_API } from '/_fusen/overlay/api.js';
import { deletionOf } from '/_fusen/overlay/state.js';
import { editAt, makeEdit } from './page.js';
import { tell } from './live.js';
import { StandIn } from './server.js';
import { remembered } from './spots.js';
import { THREADS, VISIT } from './threads.js';

export * from '/_fusen/overlay/api.js';

const goneWith = (thread, id) => deletionOf(thread, id, 'owner').remove;

export const standIn = new StandIn({
  api: PAGE_API,
  threads: THREADS,
  visit: VISIT,
  editAt,
  makeEdit,
  tell,
  goneWith,
  remembered,
});

export const request = (method, url, body) => standIn.answer(method, url, body);
export const fetchFile = (url) => standIn.file(url);
