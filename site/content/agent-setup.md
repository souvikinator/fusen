---
title: Install with your agent
lead: "Paste one line into your coding agent and it installs fusen for you. This page is what it reads."
description: "Paste one line into Claude Code, Codex, OpenCode, Pi or Hermes and the agent installs and connects fusen for you, asking before each change."
---

This page is written for your agent, not for you. To use it, paste this into Claude Code, Codex,
OpenCode, Pi or Hermes:

> {{< agent-prompt >}}

The agent reads the steps below and asks you before each one that changes your computer. Prefer to
install it yourself? See [Get started](../getting-started/).

## For the agent: install fusen

You are installing fusen for the person you are working with. fusen is a small binary: the HTML
pages you write open in their browser with a comment layer, and their comments come back to your
session. Do the steps in order. Before a step that changes their machine, say what it will do and
wait for a yes.

### 1. Check the machine

fusen runs on macOS and Linux and builds with Go 1.27 or newer.

```bash
uname -s
go version
```

If Go is missing or older, stop and tell them. Don't install Go yourself.

### 2. Build fusen

Ask before cloning. Pick a folder with them; their usual place for code is a good default.

```bash
git clone https://github.com/souvikinator/fusen && cd fusen
make build
```

This build has no login clients built in. Reviewing works as is; sharing on Cloudflare or as a
gist needs their own OAuth client later ([how](../oauth-client/)). Tell them
so.

### 3. Put it on the PATH

It goes into `~/.local/bin`, so no `sudo`. Ask first.

```bash
mkdir -p ~/.local/bin && cp dist/fusen ~/.local/bin/
fusen --help
```

If the shell can't find `fusen`, `~/.local/bin` isn't on their PATH. Show them the line to add to
their shell's startup file, and let them add it.

### 4. Show what connecting changes

Use the name of the agent you are: `claude`, `codex`, `opencode`, `pi`, `omp` or `hermes`.

```bash
fusen install claude --dry-run
```

Show them the output: the files it would add or change. Wait for a yes.

### 5. Connect

```bash
fusen install claude
fusen doctor
```

`fusen doctor` says what works and what is missing. Tell them to restart this session, so the new
hooks load.

### 6. Try it

After the restart, write a short HTML page and run `fusen open page.html --title "First page"`.
Ask them to comment on it with **Ask agent**. Their questions arrive in your session:
fix the file, then answer each thread with `fusen reply <id> "…"`. Only they resolve threads.

If something fails, read [Troubleshooting](../troubleshooting/) and tell them what you found.
