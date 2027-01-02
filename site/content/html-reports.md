---
title: Comment on an HTML report your agent wrote
linkTitle: Comment on HTML reports
searchTitle: "Comment on an HTML report from your coding agent"
group: Guides
weight: 20
lead: "Click the number that looks wrong and say so there. Your agent gets the comment and fixes the file."
description: "How to comment on an HTML report that Claude Code, Codex or another agent wrote, so the comment reaches the same session and the agent fixes the file."
---

Your agent wrote a report as an HTML page. One number in the second table looks wrong. There are three
ways to tell it:

- **Describe the spot in chat.** "In the second table, the p95 column, third row." It works for one
  change. With ten, you write more about where than about what.
- **Paste a screenshot.** The agent sees the spot, but has to find it in the file again.
- **Comment on the page itself.** The comment carries the text or the part you clicked, so nobody
  has to describe it.

fusen does the third. It is an agent-agnostic, collaborative comment layer on top of artifacts and HTML
reports, and it works with [Claude Code](../claude-code/), [Codex](../codex/),
[OpenCode](../opencode/), [Pi and oh-my-pi](../pi/) and [Hermes](../hermes/).

{{< shot name="thread" alt="An incident report open in fusen, with a comment on “2.4 s” and the agent's reply" >}}

## Try it on a report you have

[Install fusen](../getting-started/), then tell your agent:

```text
Open report.html with fusen.
```

1. Select some text, or press <kbd>C</kbd> and click anything: a number, a chart, a table cell.
2. Write what should change, or ask a question.
3. Pick **Ask agent**.

The comment goes to the session that opened the page, even if the agent was idle. It edits the file and
answers under your comment. The page reloads and shows what changed.

## Collect comments first

You don't have to send each comment right away. Pick **Comment** and it stays on the page. When you've
read everything, tell your agent:

```text
Go through all the comments on the page.
```

## Let your team comment too

[Share the page](../share-html/), and people comment on the same report from a link. They don't need an
account or fusen. Their comments never go to the agent on their own: you decide what it gets.

## Good to know

- fusen works with HTML files on your computer. It doesn't add comments to a website that is already
  online.
- It runs on macOS and Linux.
- The full guide is [Review a page](../reviewing/).
