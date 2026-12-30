---
title: Claude Code
searchTitle: "Comment on Claude Code's HTML pages"
group: Agents
weight: 20
lead: "fusen wakes Claude Code with your comments, even when it is idle."
description: "Review Claude Code's HTML output with comments: a background hook wakes the idle Claude Code session with your comment, and it edits the file and replies."
---

{{< clip video="agent-claude" alt="Left, the pricing page in the browser: you comment on the $0 price, “Add a line under this price: No card needed”, and pick Ask agent. Right, Claude Code in the terminal, idle: the comment arrives, Claude edits pricing.html and replies with fusen reply. The page reloads with the new line and the answer shows in the thread." caption="You comment in the browser; the idle Claude Code session picks it up, edits the file and answers. Real recording." >}}

## Connect

[Installing fusen](../getting-started/) connects Claude Code when you say yes. To connect by hand:

```bash
fusen install claude
```

This adds fusen's hooks to `~/.claude/settings.json` (or `$CLAUDE_CONFIG_DIR`), and the fusen skill to
`~/.claude/skills/fusen/`. Restart any Claude Code sessions that are open, so they load the hooks.

You can also start with the [Claude Code plugin](../plugin/). With the command above, you don't need it.

## What you see

From your first message in a session, a hook listens in the background. Between turns Claude is
idle: you can still type to it, and it uses no tokens.

When you send a comment, Claude wakes up with it. In the terminal it shows as **Stop hook
feedback**. Claude edits the file, answers under your comment, and listens again.

If you type to Claude yourself, any comments that are waiting go along with your message.

## The desktop app

The same `fusen install claude` covers the **Code** tab of the Claude desktop app, for sessions that
run on your computer. When you send a comment, a new turn appears in the session by itself.

- Keep the app updated. It runs its own copy of Claude Code, which must be
  {{< min-version "claude" >}} or newer. `fusen doctor` tells you if it isn't.
- The app shuts down sessions you leave idle, and the page then says the agent isn't connected. When
  the app starts the session again, fusen listens again, and comments that waited wake Claude at
  once. If the page stays disconnected, send the session any message.
- Cloud sessions run on Anthropic's computers, so fusen can't reach them.

## Good to know

- fusen listens for about a day after Claude's last turn. After that, it starts again with your next
  message.
- Comments go to the session that opened the page. Another Claude session in the same folder
  doesn't get them.
- Claude Code can also publish pages to claude.ai, as artifacts.
  [How the two compare](../claude-artifacts/).
- You need Claude Code {{< min-version "claude" >}} or newer.
