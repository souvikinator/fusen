---
title: Agents
group: Agents
weight: 10
lead: "The agents fusen works with, and how your comments reach them."
description: "fusen works with Claude Code, Codex, OpenCode, Pi, oh-my-pi and Hermes. How your comments reach the agent session, and which session gets them."
---

| Agent                          | Version                                 | What `fusen install` adds           | How your comments arrive                       |
| ------------------------------ | --------------------------------------- | ----------------------------------- | ---------------------------------------------- |
| [Claude Code](../claude-code/) | {{< min-version "claude" >}} or newer   | Hooks and a skill                   | A hook wakes Claude, even when it's idle       |
| [Codex](../codex/)             | {{< min-version "codex" >}} or newer    | Hooks, a note in `AGENTS.md`        | A new turn, through Codex's background service |
| [OpenCode](../opencode/)       | {{< min-version "opencode" >}} or newer | A plugin, a note in `AGENTS.md`     | A new prompt, when the session is idle         |
| [Pi](../pi/)                   | {{< min-version "pi" >}} or newer       | An extension, a note in `AGENTS.md` | A new turn                                     |
| [oh-my-pi](../pi/)             | {{< min-version "omp" >}} or newer      | An extension, a note in `AGENTS.md` | A new turn                                     |
| [Hermes](../hermes/)           | {{< min-version "hermes" >}} or newer   | A plugin and a skill                | A new turn                                     |

It works the same way in all of them. You comment on the page. The comment arrives as a new
message in the agent session that opened the page, even if the agent was idle. The agent edits the
file, the page reloads, and the agent answers under your comment.

fusen starts, if it isn't running yet, and listens from the first message you send in a session. If
you restart an agent, the page says it isn't connected until you send it a message. Claude Code is
the exception: it listens again as soon as you resume the session. Comments you sent in between
arrive then.

If you start a new chat in the same window (`/clear` or `/new`), the pages of the old one may say the
agent isn't connected. To go on with a page in the new chat, ask the agent to open it again.

Each agent's page has a video: the page in the browser on one side, the agent in its terminal on
the other.

## What the agent runs

```bash
fusen open report.html --title "Checkout RCA"   # show a page
fusen reply c_1a2b3c4d "Added p95 next to p99"  # answer a thread
```

Agents can't close threads or share pages. Only you can.

## Which session gets your comments

The session that ran `fusen open` for that page. Two sessions in one folder never mix up their
pages.

Every agent tells fusen which session it is. fusen relies on that, and on each agent's own hooks
or plugins, so it needs the versions in the table at the top. On an older version your comments
may not reach the agent.

fusen keeps each comment until the agent confirms it got it. If a session closes, the next one
that listens gets the comment. So you might see a comment twice, but you never lose one.
