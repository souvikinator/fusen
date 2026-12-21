const PING_MS = 60_000;
const HIDDEN_FOR_MS = 5 * 60_000;
const RETRY_MS = 1000;
const RETRY_MAX_MS = 60_000;
// Ten failed tries in a row take about five minutes; then the tab stops trying until it is shown again.
const RETRY_LIMIT = 10;
const GONE = new Set([4404, 4410]);
const BUSY = 4429;

class Live {
  #address;
  #stamp;
  #onEvent;
  #onVersion;
  #onDown;
  #onUp;
  #doc;
  #Socket;
  #dropWhenHidden;
  #socket = null;
  #connection = new AbortController();
  #retries = 0;
  #received = 0;
  #stamped = 0;
  #heard = false;
  #isDown = false;
  #ping;
  #retry;
  #hidden;

  #onMessage = async ({ data }) => {
    this.#heard = true;
    this.#retries = 0;
    if (data === 'pong') {
      return;
    }
    this.#received += 1;
    const order = this.#received;
    const { event, stamp, version } = JSON.parse(data);
    if (version) {
      this.#onVersion?.(version);
    }
    if (event && (await this.#onEvent(event)) === false) {
      return;
    }
    if (!stamp || order <= this.#stamped) {
      return;
    }
    this.#stamped = order;
    this.#stamp = stamp;
  };

  #onVisibility = () => {
    clearTimeout(this.#hidden);
    if (!this.#doc.hidden) {
      this.#connectNow();
    } else if (this.#dropWhenHidden) {
      clearTimeout(this.#retry);
      this.#hidden = setTimeout(() => this.#drop(), HIDDEN_FOR_MS);
    }
  };

  constructor({ url, since, onEvent, onVersion, onDown, onUp, dropWhenHidden, doc, Socket }) {
    this.#address = new URL(url, doc.location.href);
    this.#address.protocol = this.#address.protocol === 'https:' ? 'wss:' : 'ws:';
    this.#stamp = since;
    this.#onEvent = onEvent;
    this.#onVersion = onVersion;
    this.#onDown = onDown;
    this.#onUp = onUp;
    this.#doc = doc;
    this.#Socket = Socket;
    this.#dropWhenHidden = dropWhenHidden;
    doc.addEventListener('visibilitychange', this.#onVisibility);
    if (!this.#isLetGo) {
      this.#connect();
    }
  }

  get #isLetGo() {
    return this.#dropWhenHidden && this.#doc.hidden;
  }

  #connectNow() {
    if (this.#socket) {
      return;
    }
    this.#retries = 0;
    this.#connect();
  }

  #connect() {
    clearTimeout(this.#retry);
    if (this.#stamp) {
      this.#address.searchParams.set('since', this.#stamp);
    }
    this.#connection = new AbortController();
    const { signal } = this.#connection;
    const socket = new this.#Socket(this.#address.href);
    this.#socket = socket;
    const onOpen = () => {
      this.#heard = true;
      this.#markUp();
      this.#ping = setInterval(() => this.#checkAndPing(socket), PING_MS);
    };
    socket.addEventListener('open', onOpen, { signal });
    socket.addEventListener('message', this.#onMessage, { signal });
    socket.addEventListener('close', ({ code, reason }) => this.#onClose(code, reason), { signal });
  }

  // Tells the page once when the server is lost and once when a connection reaches it again.
  #markDown() {
    if (this.#isDown) {
      return;
    }
    this.#isDown = true;
    this.#onDown?.();
  }

  #markUp() {
    if (!this.#isDown) {
      return;
    }
    this.#isDown = false;
    this.#onUp?.();
  }

  #checkAndPing(socket) {
    if (!this.#heard) {
      this.#drop();
      this.#connectNow();
      return;
    }
    this.#heard = false;
    socket.send('ping');
  }

  #drop() {
    clearTimeout(this.#retry);
    clearInterval(this.#ping);
    this.#connection.abort();
    this.#socket?.close(1000);
    this.#socket = null;
  }

  #onClose(code, reason) {
    this.#drop();
    if (GONE.has(code)) {
      this.#onEvent('reload');
      return;
    }
    if (code === BUSY) {
      this.#onEvent('busy', reason);
      return;
    }
    this.#markDown();
    if (this.#isLetGo || this.#retries >= RETRY_LIMIT) {
      return;
    }
    const wait = Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** this.#retries) * (0.5 + Math.random());
    this.#retry = setTimeout(() => this.#connect(), wait);
    this.#retries += 1;
  }

  stop() {
    clearTimeout(this.#hidden);
    this.#doc.removeEventListener('visibilitychange', this.#onVisibility);
    this.#drop();
  }
}

export function listen(
  url,
  onEvent,
  { since = '', onVersion, onDown, onUp, dropWhenHidden = false, doc = document, Socket = WebSocket } = {},
) {
  const live = new Live({ url, since, onEvent, onVersion, onDown, onUp, dropWhenHidden, doc, Socket });
  return () => live.stop();
}
