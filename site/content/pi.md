---
title: Pi and oh-my-pi
searchTitle: "Comment on Pi and oh-my-pi's HTML pages"
group: Agents
weight: 50
lead: "A fusen extension gives Pi or oh-my-pi your comments as a new message."
description: "Use fusen with Pi and oh-my-pi: an extension starts a new turn with your page comments, and the agent edits the file and replies."
---

{{< clip video="agent-pi" alt="Left, the pricing page in the browser: you comment on the $0 price, “Add a line under this price: No card needed”, and pick Ask agent. Right, Pi in the terminal, idle: the comment arrives as a new message, Pi edits pricing.html and runs fusen reply. The page reloads with the new line and the answer shows in the thread." caption="You comment in the browser; the idle Pi session gets it as a new message, edits the file and answers. Real recording." >}}

## Connect

[Installing fusen](../getting-started/) connects Pi and oh-my-pi when you say yes. To connect by hand:

```bash
fusen install pi    # or: fusen install omp
```

This adds the fusen extension to `~/.pi/agent/extensions/` (or `$PI_CODING_AGENT_DIR`) for Pi, or
`~/.omp/agent/extensions/` for oh-my-pi, and a skill to `skills/` next to it. Restart Pi, or run
`/reload`.

## What you see

The extension listens from your first message in a session. When you send a comment, Pi gets it as a new
message as soon as it is idle. Pi edits the file and answers under your comment.

oh-my-pi uses the same extension and works the same way.

## Good to know

- You need Pi {{< min-version "pi" >}} or newer, or oh-my-pi {{< min-version "omp" >}} or newer. On an older
  version the page says the agent isn't connected.
