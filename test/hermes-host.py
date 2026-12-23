"""A stand-in for Hermes around fusen's plugin, for plugins.test.js.

Usage: hermes-host.py <plugin file> <session key>. It runs the hooks named on stdin, one JSON object per line,
and prints what the plugin did: the messages it put in a chat, what it logged, and the session id it set.
"""

import importlib.util
import json
import logging
import sys
import types


def say(**what: object) -> None:
    """Print one JSON line, whole even when the plugin's threads speak at once."""
    sys.stdout.write(json.dumps(what) + '\n')
    sys.stdout.flush()


class Notices(logging.Handler):
    """Reports what the plugin logs, as Hermes' log would show it."""

    def emit(self, record: logging.LogRecord) -> None:
        """Print the record's message."""
        say(notice=record.getMessage())


class Host:
    """What a plugin gets from Hermes."""

    def __init__(self) -> None:
        """Start with no hooks and a chat that takes messages."""
        self.hooks = {}
        self.is_failing = False

    def register_hook(self, name: str, callback: object) -> None:
        """Keep the plugin's callback for a hook."""
        self.hooks[name] = callback

    def inject_message(self, text: str, *, session_key: str | None) -> bool:
        """Take a message, or refuse it."""
        if not self.is_failing:
            say(delivered=text, key=session_key)
        return not self.is_failing


def fake_gateway(key: str) -> None:
    """Put a gateway.session_context in place that knows one chat's key."""
    context = types.ModuleType('gateway.session_context')
    context.get_session_env = lambda _name, default='': key or default
    context.set_current_session_id = lambda session_id: say(current=session_id)
    gateway = types.ModuleType('gateway')
    gateway.session_context = context
    sys.modules.update({'gateway': gateway, 'gateway.session_context': context})


def main() -> None:
    """Load the plugin and run the hooks stdin names."""
    file, key = sys.argv[1:]
    fake_gateway(key)
    logging.getLogger().addHandler(Notices())
    spec = importlib.util.spec_from_file_location('fusen_plugin', file)
    plugin = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(plugin)
    host = Host()
    plugin.register(host)
    say(ready=True)
    for line in sys.stdin:
        call = json.loads(line)
        if 'failing' in call:
            host.is_failing = call['failing']
        else:
            host.hooks[call['hook']](session_id=call['session'], platform='cli')


main()
