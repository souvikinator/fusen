"""fusen's Hermes plugin: tells fusen when a turn starts and ends, and starts a turn when comments arrive.

It does the same job as opencode/plugin.js and pi/extension.ts. It needs Hermes 0.21.6 or newer.
"""

from __future__ import annotations

import json
import logging
import subprocess
import threading
from concurrent.futures import Future, ThreadPoolExecutor
from typing import TYPE_CHECKING

from gateway import session_context

if TYPE_CHECKING:
    from collections.abc import Callable

    from hermes_cli.plugins import PluginContext

FUSEN = '__FUSEN_EXECUTABLE__'
AGENT = '__FUSEN_AGENT__'

logger = logging.getLogger(__name__)


class Session:
    """One chat: its listeners, whether a turn runs, and what fusen was told, in the order it happened."""

    def __init__(self, session_id: str, inject: Callable[[str], bool]) -> None:
        """Take the chat's id and what puts a message in it."""
        self._id = session_id
        self._inject = inject
        self._idle = threading.Event()
        self._closed = False
        self._listeners: set[subprocess.Popen[str]] = set()
        # One worker, so fusen hears a turn's end after its start and before the next turn's start.
        self._told = ThreadPoolExecutor(max_workers=1, thread_name_prefix='fusen')

    def begin_turn(self) -> None:
        """Start the turn's listener, which tells fusen the turn started."""
        self._idle.clear()
        self._told.submit(self._start_listening)

    def end_turn(self) -> None:
        """Tell fusen the turn ended, so comments can come in."""
        self._idle.set()
        self._told.submit(self._tell_turn_ended)

    def close(self) -> None:
        """Stop listening: the chat is over."""
        self._closed = True
        self._idle.set()
        for listener in list(self._listeners):
            listener.terminate()
        self._told.shutdown(wait=False)

    def _hook(self, name: str) -> list[str]:
        return [FUSEN, 'hook', name, '--agent', AGENT, '--session', self._id]

    # One listener per turn. A newer turn never stops it: the server replaces it, or it is finishing a
    # hand-over, which stopping would deliver twice. Returns once the listener said it is listening, which
    # is when fusen knows the turn started, or ended.
    def _start_listening(self) -> None:
        try:
            listener = subprocess.Popen(
                self._hook('listen'),
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
            )
        except OSError:
            logger.exception("fusen: the listener didn't start")
            return
        self._listeners.add(listener)
        if self._closed:
            listener.terminate()
        listening: Future[None] = Future()
        threading.Thread(target=self._hear, args=(listener, listening), name='fusen-listener', daemon=True).start()
        listening.result()

    # The listener prints {"listening":true} once it has marked the turn started, then {"text":...} when
    # comments arrive, and waits for an answer: ok confirms them, anything else keeps them waiting.
    def _hear(self, listener: subprocess.Popen[str], listening: Future[None]) -> None:
        answer = None
        try:
            for line in listener.stdout:
                message = json.loads(line)
                if 'text' in message:
                    answer = 'ok\n' if self._deliver(message['text']) else 'failed\n'
                    break
                listening.set_result(None)
            _, said = listener.communicate(answer)
        finally:
            self._listeners.discard(listener)
            if not listening.done():
                listening.set_result(None)
        if listener.returncode != 0 and not self._closed:
            logger.error('fusen refused to listen: %s', said.strip().removeprefix('fusen: '))

    # The terminal chat cuts a running turn short when a message is put in, so this waits for the turn's end.
    def _deliver(self, text: str) -> bool:
        self._idle.wait()
        if self._closed:
            return False
        delivered = self._inject(text)
        if not delivered:
            logger.error("fusen: Hermes didn't take the comments, so they still wait")
        return delivered

    def _tell_turn_ended(self) -> None:
        try:
            subprocess.run(self._hook('turn-ended'), stdin=subprocess.DEVNULL, capture_output=True, check=True)
        except (OSError, subprocess.CalledProcessError):
            logger.exception("fusen: it couldn't be told that the turn ended")


def register(ctx: PluginContext) -> None:
    """Listen to every chat this Hermes process runs."""
    sessions: dict[str, Session] = {}
    lock = threading.Lock()

    # Only a terminal chat that runs in its own process has no key: a message without one goes to that chat.
    def injector(key: str) -> Callable[[str], bool]:
        def inject(text: str) -> bool:
            return ctx.inject_message(text, session_key=key or None)

        return inject

    def on_turn_start(session_id: str, **_: object) -> None:
        key = session_context.get_session_env('HERMES_SESSION_KEY')
        if not key:
            # In that process every agent that starts, such as the self-review after a turn, replaces the
            # session id its commands see. `fusen open` needs the id of this chat.
            session_context.set_current_session_id(session_id)
        with lock:
            session = sessions.setdefault(session_id, Session(session_id, injector(key)))
        session.begin_turn()

    def on_turn_end(session_id: str, **_: object) -> None:
        with lock:
            session = sessions.get(session_id)
        if session:
            session.end_turn()

    def on_closed(session_id: str | None = None, **_: object) -> None:
        with lock:
            session = sessions.pop(session_id, None)
        if session:
            session.close()

    ctx.register_hook('pre_llm_call', on_turn_start)
    ctx.register_hook('on_session_end', on_turn_end)
    ctx.register_hook('on_session_finalize', on_closed)
