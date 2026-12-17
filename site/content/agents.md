---
title: Agents
group: Agents
weight: 10
lead: "The agents fusen works with, and how your comments reach them."
description: "fusen works with Claude Code, Codex, OpenCode, Pi and oh-my-pi. How your comments reach the agent session, and which session gets them."
---

| Agent                          | What `fusen install` adds           | How your comments arrive                       |
| ------------------------------ | ----------------------------------- | ---------------------------------------------- |
| [Claude Code](../claude-code/) | Hooks and a skill                   | A hook wakes Claude, even when it's idle       |
| [Codex](../codex/)             | Hooks, a note in `AGENTS.md`        | A new turn, through Codex's background service |
| [OpenCode](../opencode/)       | A plugin, a note in `AGENTS.md`     | A new prompt, when the session is idle         |
| [Pi, oh-my-pi](../pi/)         | An extension, a note in `AGENTS.md` | A new turn                                     |

It works the same way in all of them. You comment on the page. The comment arrives as a new
message in the agent session that opened the page, even if the agent was idle. The agent edits the
file, the page reloads, and the agent answers under your comment.

Each agent's page has a video: the page in the browser on one side, the agent in its terminal on
the other.

Using another agent? It can run `fusen pull` to fetch your comments.

## What the agent runs

```bash
fusen open report.html --title "Checkout RCA"   # show a page
fusen reply c_1a2b3c4d "Added p95 next to p99"  # answer a thread
fusen pull                                      # fetch comments, for agents without hooks
```

Agents can't close threads or share pages. Only you can.

## Which session gets your comments

The session that ran `fusen open` for that page.

OpenCode and Pi can't tell fusen which session they are. If you run two of them in the same
folder, pass `--session` to `fusen open`.

fusen keeps each comment until the agent confirms it got it. If a session closes, the next one
that listens gets the comment. So you might see a comment twice, but you never lose one.
