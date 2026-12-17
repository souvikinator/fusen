---
title: Codex
group: Agents
weight: 30
lead: "fusen starts a new turn in your idle Codex session with your comments."
description: "Use fusen with OpenAI Codex: your comments start a new turn in the idle Codex session through the app-server daemon, or hold the turn open."
---

{{< clip video="agent-codex" alt="Left, the pricing page in the browser: you comment on the $30 price, “Add a line under this price: Includes SSO”, and pick Ask agent. Right, Codex in the terminal, idle: the comment arrives as a new message, Codex edits the file and runs fusen reply. The page reloads with the new line and the answer shows in the thread." caption="You comment in the browser; fusen starts a turn in the idle Codex session, which edits the file and answers. Real recording." >}}

## Connect

```bash
fusen install codex
```

This adds two hooks to `~/.codex/hooks.json` (or `$CODEX_HOME`) and a short note to
`~/.codex/AGENTS.md`. Then:

1. Restart any Codex sessions that are open.
2. Codex asks you to review new hooks. Open `/hooks` and trust fusen's two: Stop and
   UserPromptSubmit.

## How it works

A Codex hook can't wake a session that is idle. So fusen uses Codex's **app-server daemon**: the
background service that Codex sessions run on.

When a turn ends, a small fusen process waits for your comments. When one arrives, it starts a new
turn with it, as if you had typed it. While it waits, the session is idle: no spinner, and no
tokens used.

Codex normally starts the daemon by itself with your first session. But a session started with
`-c`, `--enable`, `--disable` or `--search` runs without the daemon. To keep those settings and
the daemon, put them in `~/.codex/config.toml` instead.

## Holding the turn

If a session doesn't run on the daemon, fusen does the next best thing: it keeps the turn open
until your comments arrive. Codex shows "Working", but the model is idle and uses no tokens.

- Press **Esc** to type to Codex yourself.
- Click **Finish review** on the page to let the turn end.

{{< clip image="codex-hold" alt="Codex after replying: Working, with the note: Waiting for your fusen comments, model idle, no tokens used, Esc to chat, Finish in fusen to end." caption="Holding: the turn waits for your comments." >}}

You can also choose this on purpose:

```bash
fusen install codex --wake hold     # hold each turn open
fusen install codex --wake daemon   # back to the default
```

## Good to know

- fusen never interrupts a turn you started. Comments that arrive during it wait until it ends.
- If Codex shows "Reconnecting to server…", the daemon stopped. Run
  `codex app-server daemon start`, and open sessions come back with their history.
- Every Codex session uses the environment variables of the terminal that started the daemon. If
  you change one (an API key, `FUSEN_HOME`), run `codex app-server daemon restart` when no turn
  is running.
- The daemon runs its own copy of Codex and keeps it up to date. If it's ever older than your
  `codex`, Codex warns you; update it with `/daemon` in Codex.

`fusen doctor` tells you which of the two ways Codex is using, whether the daemon is running, and
whether it is older than your Codex.
