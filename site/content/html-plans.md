---
title: Review your agent’s plan as an HTML page
linkTitle: HTML plans
searchTitle: "HTML plans in Claude Code, Codex and OpenCode"
group: Guides
weight: 30
lead: "Ask for the plan as a page instead of Markdown, comment on the parts you disagree with, and only then let it code."
description: "When an HTML plan beats Markdown, a prompt that asks your coding agent for one, and how to comment on the plan with your team before any code is written."
---

A long plan in Markdown is easy to skim and hard to check. As an HTML page, the same plan can have a
diagram, a mockup and options side by side. An engineer on the Claude Code team
[wrote about why they prefer HTML](https://claude.com/blog/using-claude-code-the-unreasonable-effectiveness-of-html).

## HTML or Markdown?

| Ask for HTML when                        | Stay with Markdown when                         |
| ---------------------------------------- | ----------------------------------------------- |
| You want to compare options side by side | The plan is a short list of steps               |
| A diagram or a mockup explains it best   | The file stays in the repo and people edit it   |
| Other people have to read it and say yes | You want to see its changes as a clean Git diff |

HTML also costs the agent more tokens. For a small change, Markdown is quicker.

## Ask for it

```text
Write the plan for the new checkout as plan.html and open it with fusen. Show the options side by side and draw the data flow. Don't change any code until I say so.
```

The last sentence matters. fusen shows the plan and carries your comments. It doesn't stop the agent from
starting.

In Claude Code, do this outside plan mode, because plan mode usually blocks Claude from writing files.

## Comment on the plan

[fusen](../introduction/) is an agent-agnostic, collaborative comment layer on top of artifacts and HTML
reports. On a plan, that means:

- **Question one step.** Click it, ask "why not reuse the old table?" and pick **Ask agent**. The answer
  shows under your comment.
- **Change the plan there.** The agent edits the file, and the page marks what changed.
- **Bring in the people it affects.** [Share the page](../share-html/), and they comment from the link.
- **Check an answer in private first** with **Ask agent privately**, then make it public if it helps.

When the plan is right, tell your agent to build it.

## If you want an approve button

Some tools step in when the agent proposes a plan, and let you approve it or send it back. Plannotator is
one. [fusen vs Plannotator](../plannotator/) shows when that fits better.
