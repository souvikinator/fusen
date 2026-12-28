---
title: fusen vs Claude artifacts
searchTitle: "A Claude artifacts alternative: how fusen compares"
group: Start
weight: 20
lead: "With both, you comment on a page your agent wrote, and the agent answers. Here is how to choose."
description: "fusen and Claude artifacts compared: the agents and plans they need, where the page lives, who can comment without an account, and when to choose each."
---

An [artifact](https://code.claude.com/docs/en/artifacts) is a page that Claude publishes to claude.ai.
fusen is an agent-agnostic, collaborative comment layer on top of artifacts and HTML reports. It runs on
your computer and works with any HTML file your agent writes.

|                               | Claude artifacts                                                                         | fusen                                                                               |
| ----------------------------- | ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| **Works with**                | Claude                                                                                   | Claude Code, Codex, OpenCode, Pi, oh-my-pi and Hermes                               |
| **What you need**             | A Pro, Max, Ultra, Team or Enterprise plan, and a claude.ai login                        | macOS or Linux. fusen is free and open source                                       |
| **Where the page is**         | On claude.ai                                                                             | On your computer. Sharing puts a copy online                                        |
| **Who you can share it with** | People in your organization, on Team and Enterprise plans. Or anyone, with a public link | Anyone on your wifi. Or anyone, with a Cloudflare or GitHub gist link               |
| **Who can comment**           | People in your organization. With only the public link, you can't see or add comments    | Anyone with a wifi or Cloudflare link, without an account. A gist link is read-only |
| **Who can ask the agent**     | You, and the editors you add                                                             | Only you                                                                            |
| **Live data**                 | Yes, through claude.ai connectors                                                        | No connectors                                                                       |

## Choose artifacts when

- **Your whole team is on Claude.** Artifacts are part of Claude Code, so there is nothing else to install.
- **You want the page hosted for you.** It gets a link on claude.ai. With fusen, a link that works while
  your laptop is off needs your own Cloudflare or GitHub account.
- **The page needs live data.** An artifact can load it from connectors each time someone opens it.
- **You want roles.** On Team and Enterprise plans, you can make people in your organization
  commenters or editors.
- **You work in cloud sessions.** Artifacts work there. fusen can't reach them.

## Choose fusen when

- **You use another agent, or more than one.** Comments work the same way in [all six](../agents/).
- **People outside your organization should comment.** They open a wifi or Cloudflare link and type
  a name. They don't need an account.
- **You use Claude Code with an API key.** Artifacts can't be published then.
- **The page should stay on your computer** until you decide to [share it](../sharing/).

## Can I use both?

Yes. Claude publishes an artifact from an HTML file, and fusen opens any HTML file on your computer.
So Claude can open a draft in fusen first, you go over it together, and then Claude publishes the same
file as an artifact.

- Comments stay where you wrote them. fusen doesn't copy them to claude.ai or back.
- Connectors only work on claude.ai. In fusen, those parts of the page have no live data.

Checked on 25 December 2026 against Anthropic's
[page about artifacts](https://code.claude.com/docs/en/artifacts).
