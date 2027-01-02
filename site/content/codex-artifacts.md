---
title: Artifacts for Codex and OpenCode
searchTitle: "Artifacts for Codex and OpenCode, like Claude's"
group: Guides
weight: 10
lead: "Claude has pages you can comment on and share. Here is how to get the same with Codex, OpenCode and other agents."
description: "Is there a Claude artifacts equivalent for Codex or OpenCode? What each one can show, comment on and share today, and how fusen adds the rest."
---

In Claude Code, an [artifact](https://code.claude.com/docs/en/artifacts) is a web page that Claude
publishes to claude.ai. You share the link, and people in your organization can comment on it.

Codex and OpenCode can write the same kind of page: an HTML file. The difference is what you can do
with it afterwards.

## What you get today

|                                                                                 | See the page             | Point at a part and ask for a change |
| ------------------------------------------------------------------------------- | ------------------------ | ------------------------------------ |
| **Claude Code**                                                                 | On claude.ai             | Yes, on the page                     |
| **Codex in the [ChatGPT app](https://learn.chatgpt.com/docs/artifacts-viewer)** | In the app, as a preview | Yes, with annotations                |
| **Codex CLI**                                                                   | Open the file yourself   | No, you describe it in chat          |
| **Any of them, or OpenCode, with fusen**                                        | In your browser          | Yes, on the page                     |

If you work alone in the ChatGPT app, its own preview may be all you need. fusen helps when you use the
terminal, use more than one agent, or want other people to comment too.

## Add it to Codex or OpenCode

fusen is an agent-agnostic, collaborative comment layer on top of artifacts and HTML reports. It is free
and open source, and it runs on your computer.

```bash
{{< install-command >}}
```

It finds Codex and OpenCode on your computer and asks before it connects them. Restart your agent. In Codex, also open `/hooks` and trust fusen's hooks. Then ask for a page:

```text
Compare our three plans in a short HTML report and open it with fusen.
```

The page opens in your browser. Click what should change, write a comment and pick **Ask agent**. It
goes to the session that wrote the page. The agent edits the file, the page reloads, and the answer is
under your comment.

## Share it

Click **Share** and send the link. People open it in their browser and comment, without an account.
Only you can ask the agent. [Share a page your agent made](../share-html/) compares the ways to do it.

## What is different from Claude's artifacts

- **The page is a file on your computer.** Nothing goes online until you share it.
- **There are no connectors.** A page can't load live data from your other tools through fusen.
- **It works the same in [six agents](../agents/).** You can switch and keep the way you review.

More in [fusen vs Claude artifacts](../claude-artifacts/). The setup for each agent is on
[Codex](../codex/) and [OpenCode](../opencode/).

Checked on 28 December 2026 against the pages linked above.
