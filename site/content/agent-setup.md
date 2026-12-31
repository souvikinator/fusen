---
title: Install with your agent
lead: "Paste one line into your coding agent and it installs fusen for you. This page is what it reads."
description: "Paste one line into Claude Code, Codex, OpenCode, Pi, oh-my-pi or Hermes and the agent installs and connects fusen for you, asking before each change."
---

This page is written for your agent, not for you. To use it, paste this into your coding agent:

```text
{{< agent-prompt >}}
```

The agent reads the steps below and asks you before each one that changes your computer. Prefer to
install it yourself? See [Get started](../getting-started/).

## For the agent: install fusen

You are installing fusen for the person you are working with. fusen is a small binary: the HTML
pages you write open in their browser with a collaborative comment layer on top, and what they ask
comes back to your session. Do the steps in order. Before a step that changes their machine, say what it will do and
wait for a yes.

### 1. Install fusen

fusen runs on macOS and Linux. The script downloads the latest release from GitHub, checks it, and puts
`fusen` in `~/.local/bin`. It needs no `sudo`. Say so, and wait for a yes.

End the command with the name of the agent you are: `claude`, `codex`, `opencode`, `pi`, `omp` or `hermes`.

```bash
{{< install-command >}} -s -- claude --dry-run
fusen --version
```

With `--dry-run` nothing is connected yet: the script installs fusen and lists the files that connecting
would add or change. Show them that list, and wait for a yes.

If the shell can't find `fusen`, `~/.local/bin` isn't on their PATH. Show them the line the script
printed, and let them add it to their shell's startup file.

### 2. Connect

```bash
fusen install claude
fusen doctor
```

`fusen doctor` says what works and what is missing. Tell them to restart this session, so the new
hooks load.

### 3. Try it

After the restart, write a short HTML page and run `fusen open page.html --title "First page"`.
Ask them to comment on it with **Ask agent**. Their questions arrive in your session:
fix the file, then answer each thread with `fusen reply <id> "…"`. Only they resolve threads.

If something fails, read [Troubleshooting](../troubleshooting/) and tell them what you found.
