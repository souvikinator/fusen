---
title: Plugin and skill
searchTitle: "fusen as a Claude Code or Codex plugin"
group: Agents
weight: 15
lead: "Add fusen as a plugin in Claude Code or Codex, or as a skill in other agents."
description: "Add fusen as a plugin in Claude Code or Codex, or as a skill in OpenCode, Pi, oh-my-pi and Hermes. What the plugin does, and what you still need to install."
---

fusen opens your agent's HTML pages in the browser, and brings your comments back to the agent. The
plugin only teaches the agent when to open a page with fusen, and how to answer your comments. fusen
itself is a separate program, so there are two steps.

> Already ran `fusen install`? Then you have all of this, and don't need the plugin.

## 1. Add the plugin

**Claude Code.** Type this in a session:

```text
/plugin install fusen --marketplace souvikinator/fusen
```

**Codex.** Run these in a terminal:

```bash
codex plugin marketplace add souvikinator/fusen
codex plugin add fusen@fusen
```

**Other agents.** OpenCode, Pi, oh-my-pi and Hermes take it as a skill. Run this in a terminal:

```bash
npx skills add souvikinator/fusen -g
```

`-g` adds the skill for all your projects. Without it, only the project you're in gets it.

## 2. Install and connect fusen

fusen runs on macOS and Linux. Run these in a terminal, or
[let your agent do it](../agent-setup/):

```bash
{{< install-command >}}
fusen install claude   # or codex, opencode, pi, omp, hermes, all
```

Then start a new session. Codex also asks you to [trust the new hooks](../codex/#connect).

`fusen install` adds the hooks that bring your comments back to the agent. The plugin has none, so
having both is fine: every comment still arrives once.

If you skip this step, your agent still writes the page. It gives you the file's path and tells you how
to set fusen up. It doesn't install anything by itself.

## Update or remove it

| Agent        | Update                                   | Remove                            |
| ------------ | ---------------------------------------- | --------------------------------- |
| Claude Code  | `claude plugin update fusen@fusen`       | `claude plugin uninstall fusen`   |
| Codex        | `codex plugin marketplace upgrade fusen` | `codex plugin remove fusen@fusen` |
| Other agents | `npx skills update fusen`                | `npx skills remove -g fusen`      |

Run these in a terminal, then start a new session. If you added the skill without `-g`, run its commands
in that project, and leave `-g` out.

If you still use fusen in Claude Code or Hermes after `npx skills remove`, run `fusen install` for it
again. Both keep the skill in the same place, so removing it takes away fusen's own copy too.

This covers the plugin or skill only. To update fusen itself, see [Update](../getting-started/#update).
