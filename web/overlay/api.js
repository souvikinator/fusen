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

export const commentUrl = (id) => `${PAGE_API}/comments/${id}`;

class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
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
    throw new ApiError(await refusalOf(response), response.status);
  }
  return response.json();
}

async function reach(url, init) {
  try {
    return await fetch(url, init);
  } catch (error) {
    throw new UnreachableError(UNREACHABLE, { cause: error });
  }
}

async function refusalOf(response) {
  try {
    const { error } = await response.json();
    return error || response.statusText;
  } catch (error) {
    if (error instanceof SyntaxError) {
      return response.statusText;
    }
    throw error;
  }
}
