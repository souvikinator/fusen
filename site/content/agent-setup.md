---
title: Install with your agent
lead: "Paste one line into your coding agent and it installs fusen for you. This page is what it reads."
description: "Paste one line into Claude Code, Codex, OpenCode, Pi, oh-my-pi or Hermes and the agent installs and connects fusen for you, asking first."
---

This page is written for your agent, not for you. To use it, paste this into your coding agent:

> {{< agent-prompt >}}

The agent reads the steps below and asks you before it changes your computer. Prefer to
install it yourself? See [Get started](../getting-started/).

## For the agent: install fusen

You are installing fusen for the person you are working with. fusen is a small binary: the HTML
pages you write open in their browser with a collaborative comment layer on top, and what they ask
comes back to your session.

### 1. Say what it will change, and ask

fusen runs on macOS and Linux. Tell them what the next step does, and wait for a yes:

- It downloads the latest release from GitHub, checks it, and puts `fusen` in `~/.local/bin`. No `sudo`.
- It connects you, and no other agent: it adds a skill, and hooks or a plugin, to your own settings
  folder. A file it changes is kept next to it as `.bak`.

### 2. Install and connect

End the command with the name of the agent you are: `claude`, `codex`, `opencode`, `pi`, `omp` or
`hermes`.

```bash
{{< install-command >}} -s -- claude
~/.local/bin/fusen doctor
```

Show them the files it lists as created or updated. `fusen doctor` says what works and what is missing.
If the script says `~/.local/bin` isn't on their PATH, show them the line it printed, and let them add
it to their shell's startup file.

Then tell them to restart this session, so fusen loads.

### 3. Try it

After the restart, write a short HTML page and run `fusen open page.html --title "First page"`.
Ask them to comment on it with **Ask agent**. Their questions arrive in your session:
fix the file, then answer each thread with `fusen reply <id> "…"`. Only they resolve threads.

If something fails, read [Troubleshooting](../troubleshooting/) and tell them what you found.
