---
title: Hermes
searchTitle: "Comment on Hermes Agent's HTML pages"
group: Agents
weight: 60
lead: "A fusen plugin starts a turn in your Hermes chat with your comments."
description: "Use fusen with Hermes Agent: a plugin starts a new turn with your page comments, in the terminal, the TUI or the desktop app, and the agent edits the file."
---

## Connect

[Installing fusen](../getting-started/) connects Hermes when you say yes. To connect by hand:

```bash
fusen install hermes
```

This adds to `~/.hermes` (or `$HERMES_HOME`):

- the fusen plugin, in `plugins/fusen-bridge/`
- the fusen skill, in `skills/fusen/`
- a few lines in `config.yaml` that switch the plugin on and let it start turns
  (`allow_gateway_injection`). fusen uses that for your comments and nothing else. The rest of the
  file stays as it is.

Then restart Hermes.

## What you see

It works in the terminal, the TUI (`hermes --tui`) and the desktop app. The plugin listens from your
first message in a chat. When you send a comment, Hermes gets it as a new message as soon as it is
idle, also when that chat isn't the one on your screen. It edits the file and answers under your
comment.

Newer Hermes runs its chats in a background service. We tried 1.0.8, and it changes two things:

- The plain `hermes` window doesn't show what you ask from the page. The answer still reaches the
  page. Use `hermes --tui` or the desktop app to watch or stop it.
- A chat goes on after you close its window, so the page stays connected. `/quit` ends the chat.

## Good to know

- You need Hermes {{< min-version "hermes" >}} or newer.
- If you switch the plugin off with `hermes plugins disable fusen-bridge`, fusen leaves it off. Switch it on
  again with `hermes plugins enable fusen-bridge`.
- Before Hermes 1.0.5, the page can keep saying the agent is working after a model call failed. Send
  Hermes any message and it goes on.
- Hermes has to run its commands on your computer, as it does unless you changed
  `terminal.backend`. From a container or another machine, `fusen open` can't reach fusen.
