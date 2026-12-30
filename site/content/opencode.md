---
title: OpenCode
searchTitle: "Comment on OpenCode's HTML pages"
group: Agents
weight: 40
lead: "A fusen plugin gives OpenCode your comments as a new prompt when it is idle."
description: "Use fusen with OpenCode: a plugin sends your page comments as a new prompt once the session is idle, and the agent edits the file and replies."
---

{{< clip video="agent-opencode" alt="Left, the pricing page in the browser: you comment on the $0 price, “Add a line under this price: No card needed”, and pick Ask agent. Right, OpenCode in the terminal, idle: the comment arrives as a new prompt, OpenCode edits pricing.html and runs fusen reply. The page reloads with the new line and the answer shows in the thread." caption="You comment in the browser; the idle OpenCode session gets it as a new prompt, edits the file and answers. Real recording." >}}

## Connect

[Installing fusen](../getting-started/) connects OpenCode when you say yes. To connect by hand:

```bash
fusen install opencode
```

This adds the fusen plugin to `~/.config/opencode/plugins/` (or `$XDG_CONFIG_HOME/opencode`) and a
skill to `skills/` there. Restart OpenCode to load them.

OpenCode 2 runs the plugin in a background service, which goes on after you close the window. So
after installing, and after a fusen update that changes the plugin, restart the service:

```bash
opencode service restart
```

It stops any turn in progress, so wait until OpenCode is done. fusen never restarts it for you.
After a restart, the page of an open chat says the agent isn't connected until you send that chat a
message. Comments you leave meanwhile are kept and arrive then.

## What you see

The plugin listens from your first message in a session. When you send a comment, the plugin waits
until OpenCode is idle, then gives it the comment as a new prompt. OpenCode edits the file and
answers under your comment.

With OpenCode 2, this goes on after you close the window: the service still runs, so the page stays
connected and your comments are answered.

## Good to know

- OpenCode may ask you before it edits a file, as it does for any edit. Choose **Allow always**
  and it stops asking.
- You need OpenCode {{< min-version "opencode" >}} or newer. With OpenCode 2, that's
  {{< min-version "opencode" "min_version_2" >}} or newer. On an older version your comments don't reach the agent.
