const script = document.querySelector('script[data-fusen-page]');

export const PAGE_ID = script.dataset.fusenPage;
export const PAGE_API = script.dataset.fusenApi;
export const FRAME_ORIGIN = script.dataset.fusenFrameOrigin;
export const SITE = script.dataset.fusenSite ?? '';

const shipped = document.querySelector('#fusen-view');
export const SHIPPED_VIEW = shipped ? JSON.parse(shipped.textContent) : null;

export const IS_ON_LINK = script.dataset.fusenRole === 'guest';
export const IS_PHONE = IS_ON_LINK && SHIPPED_VIEW?.role === 'owner';
export const IS_GUEST = IS_ON_LINK && !IS_PHONE;
// A guest here whose phone link a new code replaced: it is told why it lost the owner's controls.
export const IS_REPLACED_PHONE = IS_GUEST && SHIPPED_VIEW?.isPhoneReplaced === true;

export const commentUrl = (id) => `${PAGE_API}/comments/${id}`;

// STALE is the code of the one refusal the Share panel handles itself: the page changed after it showed what goes out.
export const STALE = 'stale';
// TAKEN is the code of the refusal of a second photo: another one was saved first.
export const TAKEN = 'taken';
// OTHER_SOURCE is the code of the refusal of a place that names a file fusen can no longer keep.
export const OTHER_SOURCE = 'source';

class ApiError extends Error {
  constructor(message, { status, code }) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export class UnreachableError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = 'UnreachableError';
  }
}

const UNREACHABLE = IS_ON_LINK
  ? "couldn't connect. Check your connection and try again."
  : "fusen isn't answering. Run fusen open to start it again.";

export async function request(method, url, body) {
  const response = await reach(url, {
    method,
    headers: { 'content-type': 'application/json', 'x-fusen': '1' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    throw await refusalOf(response);
  }
  return response.json();
}

// fetchFile gets a file to save, refused the same way as request.
export async function fetchFile(url) {
  const response = await reach(url);
  if (!response.ok) {
    throw await refusalOf(response);
  }
  return response.blob();
}

async function reach(url, init) {
  try {
    return await fetch(url, init);
  } catch (error) {
    throw new UnreachableError(UNREACHABLE, { cause: error });
  }
}

async function refusalOf(response) {
  const { status, statusText } = response;
  try {
    const { error, code } = await response.json();
    return new ApiError(error || statusText, { status, code });
  } catch (error) {
    if (error instanceof SyntaxError) {
      return new ApiError(statusText, { status });
    }
    throw error;
  }
}
