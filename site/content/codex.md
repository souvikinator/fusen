---
title: Codex
searchTitle: "Comment on Codex's HTML pages"
group: Agents
weight: 30
lead: "fusen starts a new turn in your idle Codex session with your comments."
description: "Use fusen with OpenAI Codex, in the terminal or the desktop app: your comments start a new turn in the idle Codex session."
---

Looking for artifacts like Claude's? See [Artifacts for Codex and OpenCode](../codex-artifacts/).

{{< clip video="agent-codex" alt="Left, the pricing page in the browser: you comment on the $30 price, “Add a line under this price: Includes SSO”, and pick Ask agent. Right, Codex in the terminal, idle: the comment arrives as a new message, Codex edits the file and runs fusen reply. The page reloads with the new line and the answer shows in the thread." caption="You comment in the browser; fusen starts a turn in the idle Codex session, which edits the file and answers. Real recording." >}}

## Connect

[Installing fusen](../getting-started/) connects Codex when you say yes. To connect by hand:

```bash
fusen install codex
```

This adds fusen's hooks to `~/.codex/hooks.json` (or `$CODEX_HOME`) and a skill to
`~/.codex/skills/`, named `html-pages-reports-and-mockups-with-fusen`. Codex picks skills by their
name, so it says what fusen is for. Then:

1. Restart any Codex sessions that are open.
2. Codex asks you to review new hooks. Open `/hooks` and trust fusen's, on Stop and
   UserPromptSubmit.

You can also start with the [Codex plugin](../plugin/). With the command above, you don't need it.

## How it works

A Codex hook can't wake a session that is idle. So fusen uses Codex's **app-server daemon**: the
background service that Codex sessions run on.

From your first message in a session, a small fusen process waits for your comments. When one
arrives while Codex is idle, it starts a new turn with it, as if you had typed it. While it waits,
the session is idle: no spinner, and no tokens used.

Codex normally starts the daemon by itself with your first session. But a session started with
`-c`, `--enable`, `--disable` or `--search`, or with `codex exec`, runs without the daemon. fusen
can't start a turn in it. Your comments wait, and fusen attaches them to the next prompt you type.
To keep those settings and the daemon, put them in `~/.codex/config.toml` instead.

## The desktop app

Codex in the ChatGPT desktop app works too, for sessions that run on your computer. After
`fusen install codex`, trust fusen's hooks in the app under **Settings > Hooks**, then start a new
session. Codex doesn't run a hook you haven't trusted.

The app doesn't use the daemon, so fusen puts your comments in Codex's own message queue:

- Codex starts on them within about ten seconds, once the session is idle.
- If you press Stop, or quit the app while Codex is working, the queued comments wait until your
  next message has been answered.
- The page shows the agent as listening, not working, while Codex works on your comments.
- After you quit the app, the page says the agent isn't connected. Send the session a message to
  connect it again.
- Cloud tasks run on OpenAI's computers, so fusen can't reach them.

## Good to know

- You need Codex {{< min-version "codex" >}} or newer.
- After you quit Codex in the terminal, the daemon keeps the session open. The page stays connected, and
  Codex still answers your comments.
- fusen never interrupts a turn you started. Comments that arrive during it wait until it ends.
- If Codex shows "Reconnecting to server…", the daemon stopped. Run
  `codex app-server daemon start`, and open sessions come back with their history.
- Every Codex session uses the environment variables of the terminal that started the daemon. If
  you change one (an API key, `FUSEN_HOME`), run `codex app-server daemon restart` when no turn
  is running.
- The daemon runs its own copy of Codex and keeps it up to date. If it's ever older than your
  `codex`, Codex warns you; update it with `/daemon` in Codex.

`fusen doctor` tells you whether the daemon is running, and whether it is older than your Codex.
