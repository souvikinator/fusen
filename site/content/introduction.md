---
title: What is fusen?
linkTitle: Introduction
group: Start
weight: 5
lead: "An agent-agnostic, collaborative comment layer on top of artifacts and HTML reports. You and your team comment, and your agent fixes the file."
description: "fusen is a collaborative comment layer for the HTML pages your agent writes. Comment in the browser, and Claude Code, Codex or another agent fixes it."
aliases: ["/docs/"]
---

Coding agents write plans, reports and mockups as HTML pages. To ask for a change, you usually
have to describe the spot in chat: "the p95 column in the second table". With fusen, you click the
spot and comment on it.

{{< shot name="thread" alt="An incident report open in fusen, with a comment on “2.4 s” and the agent's reply" >}}

## How it works

<ol class="flow">
<li><b>The agent writes a page</b>and runs <code>fusen open</code></li>
<li><b>You comment on it</b>select text, or press <kbd>C</kbd> and click</li>
<li><b>The agent fixes the file</b>your comment arrives in its session</li>
<li><b>The page reloads</b>with the agent's reply under your comment</li>
</ol>

When you're happy with an answer, you close the thread. Only you can.

## With your team

<ol class="flow">
<li><b>You share a link</b>on your wifi or your own Cloudflare</li>
<li><b>Your team comments</b>with no account and no fusen</li>
<li><b>You ask the agent</b>in their thread, and it fixes the file</li>
<li><b>You publish the update</b>and the page changes for everyone</li>
</ol>

Only you can ask the agent. What other people write reaches it only when you ask in their thread.
See the ways to [share a page](../sharing/), or a whole [review with others](../collaborate/).

## Why fusen

- **It uses your own agent.** [Claude Code](../claude-code/), [Codex](../codex/),
  [OpenCode](../opencode/), [Pi and oh-my-pi](../pi/), [Hermes](../hermes/). The agent edits the real
  file.
- **Comments stay where you put them.** So does each reply.
- **All your pages are in one place.** Press <kbd>P</kbd> to [jump to any of them](../pages/).
- **It works on your phone.** [Open a page on your phone](../phone/), wherever you are.
- **It runs on your laptop.** One program, no account. Pages are kept away from your comments and
  your agent: see [Security](../security/).

Do you know Claude's artifacts or Plannotator? See how fusen compares to
[artifacts](../claude-artifacts/) and to [Plannotator](../plannotator/).

Ready? [Get started](../getting-started/) in about five minutes.
