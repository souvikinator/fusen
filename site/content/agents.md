---
title: Agents
searchTitle: "Coding agents fusen works with"
group: Agents
weight: 10
lead: "The agents fusen works with, and how your comments reach them."
description: "fusen works with Claude Code, Codex, OpenCode, Pi, oh-my-pi and Hermes. How your comments reach the agent session, and which session gets them."
---

| Agent                          | Version                                                                                       | What `fusen install` adds | How your comments arrive                                                     |
| ------------------------------ | --------------------------------------------------------------------------------------------- | ------------------------- | ---------------------------------------------------------------------------- |
| [Claude Code](../claude-code/) | {{< min-version "claude" >}} or newer                                                         | Hooks and a skill         | A hook wakes Claude, even when it's idle                                     |
| [Codex](../codex/)             | {{< min-version "codex" >}} or newer                                                          | Hooks and a skill         | A new turn, through Codex's background service or, in its app, its own queue |
| [OpenCode](../opencode/)       | {{< min-version "opencode" >}} or newer, or 2: {{< min-version "opencode" "min_version_2" >}} | A plugin and a skill      | A new prompt, when the session is idle                                       |
| [Pi](../pi/)                   | {{< min-version "pi" >}} or newer                                                             | An extension and a skill  | A new turn                                                                   |
| [oh-my-pi](../pi/)             | {{< min-version "omp" >}} or newer                                                            | An extension and a skill  | A new turn                                                                   |
| [Hermes](../hermes/)           | {{< min-version "hermes" >}} or newer                                                         | A plugin and a skill      | A new turn                                                                   |

It works the same way in all of them. You comment on the page. The comment arrives as a new
message in the agent session that opened the page, even if the agent was idle. The agent edits the
file, the page reloads, and the agent answers under your comment.

The skill tells the agent when to open a page in fusen. Older versions of fusen put a note in `AGENTS.md`
for that. fusen no longer uses that note and leaves it where it is, so you can delete it: it's the part from
`<!-- fusen:begin -->` to `<!-- fusen:end -->`.

fusen starts, if it isn't running yet, and listens from the first message you send in a session. If
you quit an agent, the page says it isn't connected. Open the session again and send it a message:
comments you sent in between arrive then. Two agents don't need that message:

- **Claude Code** listens again as soon as you resume the session.
- **Codex** in the terminal stays connected after you quit, because its background service keeps the
  session open.

If you start a new chat in the same window (`/clear` or `/new`), the pages of the old one may say the
agent isn't connected. To go on with a page in the new chat, ask the agent to open it again.

The pages about Claude Code, Codex, OpenCode and Pi each have a video: the page in the browser on one
side, the agent in its terminal on the other.

You can also start with the [plugin for Claude Code, Codex, Hermes and Pi, or the skill for the other agents](../plugin/).
With `fusen install`, you don't need it.

## What the agent runs

```bash
fusen open report.html --title "Checkout RCA"   # show a page
fusen reply c_1a2b3c4d "Added p95 next to p99"  # answer a thread
fusen comments                                  # read every comment on its pages
```

Agents can't close threads or share pages. Only you can.

## Which session gets your comments

The session that ran `fusen open` for that page. Two sessions in one folder never mix up their
pages.

Every agent tells fusen which session it is. fusen relies on that, and on each agent's own hooks
or plugins, so it needs the versions in the table at the top. On an older version your comments
may not reach the agent.

fusen keeps each comment until the agent confirms it got it. If the session closes first, the comment
waits until you open that session again. So the agent might get a comment twice, but never misses one.
