---
title: Plugin and skill
searchTitle: "fusen as a Claude Code or Codex plugin"
group: Agents
weight: 15
lead: "Add fusen from inside Claude Code or Codex, or as a skill in other agents."
description: "Add fusen as a plugin in Claude Code or Codex, or as a skill in OpenCode, Pi and Hermes. What the plugin does, and what you still need to install."
---

The plugin teaches your agent when to open a page with fusen, and how to answer your comments. It
doesn't contain fusen itself, so there are two steps.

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

**Other agents.** OpenCode, Pi and Hermes take it as a skill:

```bash
npx skills add souvikinator/fusen
```

## 2. Install and connect fusen

```bash
{{< install-command >}}
fusen install claude   # or codex, opencode, pi, omp, hermes
```

Then start a new session. `fusen install` adds the hooks that bring your comments back to the agent.
The plugin has none, so having both is fine: every comment still arrives once.

If you skip this step, your agent still writes the page. It gives you the file's path and tells you how
to set fusen up. It doesn't install anything by itself.

## Update or remove it

| Agent        | Update                             | Remove                            |
| ------------ | ---------------------------------- | --------------------------------- |
| Claude Code  | `claude plugin update fusen@fusen` | `claude plugin uninstall fusen`   |
| Codex        | `codex plugin marketplace upgrade` | `codex plugin remove fusen@fusen` |
| Other agents | `npx skills update`                | `npx skills remove fusen`         |
