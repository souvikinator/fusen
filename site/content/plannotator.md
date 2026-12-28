---
title: fusen vs Plannotator
searchTitle: "fusen vs Plannotator: which one fits you"
group: Guides
weight: 50
lead: "Both let you mark up what your agent made and send it back. They are good at different things."
description: "fusen and Plannotator compared: plans, code review and HTML pages, how your comments reach the agent, and how a team comments. When to choose each."
---

[Plannotator](https://github.com/backnotprop/plannotator) and fusen are both free, open source and run on
your computer. Plannotator is older, much better known and does more. fusen does one thing: it is an
agent-agnostic, collaborative comment layer on top of artifacts and HTML reports.

|                                  | Plannotator                                                                                                                         | fusen                                                                |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| **Made for**                     | Plans, code changes, documents and HTML                                                                                             | HTML pages: reports, plans and mockups                               |
| **Opens**                        | Markdown, HTML, web addresses, folders and local sites                                                                              | HTML files                                                           |
| **Code review**                  | Yes, for local changes, GitHub and GitLab                                                                                           | No                                                                   |
| **Approve a plan**               | Yes, it can step in when the agent proposes one                                                                                     | No. You tell the agent to wait                                       |
| **How comments reach the agent** | You mark up the page, then send everything together. Each round is a new review                                                     | One at a time, when you pick **Ask agent**. The page stays open      |
| **Where the answer is**          | In the agent's next version. With Claude Code, Pi and OpenCode 2, it can also answer questions inside Plannotator                   | Under your comment, on the page, with every agent                    |
| **Other people**                 | They mark up a link and send one back, which you import. Its hosted Workspaces are replacing that, and there teams comment together | They open your link and comment on the same page, without an account |
| **Agents**                       | More than ten, also Copilot CLI, Gemini CLI and Amp                                                                                 | [Six](../agents/)                                                    |
| **Windows**                      | Yes                                                                                                                                 | No, only macOS and Linux                                             |

## Choose Plannotator when

- **You review code or Markdown plans.** fusen does neither.
- **The agent must not start before you approve.** Plannotator can hold a plan until you do.
- **You use Windows**, or an agent that fusen doesn't support.

## Choose fusen when

- **Your agent writes HTML pages,** and you go back and forth on them for a while.
- **You want a conversation on the page.** Each comment is a thread. The agent answers in it, you write
  back, and it stays there until you close it.
- **Other people should comment live.** They use a link on your wifi or on your own Cloudflare account.
- **You want to decide what the agent hears.** Other people's comments reach it only when you ask it.

## Can I use both?

Yes. For example, Plannotator for plans and code, and fusen for the pages your agent writes.

Checked on 28 December 2026 against Plannotator's
[README](https://github.com/backnotprop/plannotator) and [docs](https://docs.plannotator.ai/). Something out
of date? [Tell us](https://github.com/souvikinator/fusen/issues).
