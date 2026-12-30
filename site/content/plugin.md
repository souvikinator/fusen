---
title: Plugin and skill
searchTitle: "fusen as a Claude Code, Codex, Hermes or Pi plugin"
group: Start
weight: 15
lead: "Another way to start with fusen: from inside your agent."
description: "Start with fusen as a plugin in Claude Code, Codex, Hermes or Pi, or as a skill in OpenCode and oh-my-pi. Your agent then helps you set it up."
---

There are two ways to start with fusen, and you need only one:

- **[Get started](../getting-started/).** You install fusen and it connects your agent. That already gives
  your agent everything in the plugin, so you can skip this page.
- **The plugin or skill, on this page.** You add it to your agent first. The agent then tells you how to
  set up fusen when it writes a page for you.

## Add it

**Claude Code.** Type this in a session:

```text
/plugin install fusen --marketplace souvikinator/fusen
```

**Codex.** Run these in a terminal:

```bash
codex plugin marketplace add souvikinator/fusen
codex plugin add fusen@fusen
```

**Hermes.** Run this in a terminal:

```bash
hermes plugins install fusen-comments --enable
```

The name matters: `fusen` in Hermes' catalog is somebody else's plugin, for sticky notes.

**Pi.** Run this in a terminal:

```bash
pi install npm:pi-fusen
```

**Other agents.** OpenCode and oh-my-pi take it as a skill. Run this in a terminal:

```bash
npx skills add souvikinator/fusen -g
```

`-g` adds the skill for all your projects. Without it, only the project you're in gets it.

## What happens next

Start a new session and ask your agent for a page. The plugin only teaches the agent how to use fusen;
fusen itself is a separate program. So the first time, the agent gives you the page's path and tells
you how to install fusen and connect it. It doesn't install anything by itself.

Once fusen is connected, pages open in your browser and your comments go back to the agent. You can
keep the plugin: every comment still arrives once. If you added the skill in Pi or oh-my-pi, they may warn
about two skills named `fusen` when they start, this one and fusen's own. That's harmless.

## Update or remove it

| Agent        | Update                                   | Remove                                 |
| ------------ | ---------------------------------------- | -------------------------------------- |
| Claude Code  | `claude plugin update fusen@fusen`       | `claude plugin uninstall fusen`        |
| Codex        | `codex plugin marketplace upgrade fusen` | `codex plugin remove fusen@fusen`      |
| Hermes       | `hermes plugins update fusen-comments`   | `hermes plugins remove fusen-comments` |
| Pi           | `pi update npm:pi-fusen`                 | `pi remove npm:pi-fusen`               |
| Other agents | `npx skills update fusen`                | `npx skills remove -g fusen`           |

Run these in a terminal, then start a new session. If you added the skill without `-g`, run its commands
in that project, and leave `-g` out.

If you still use fusen in Claude Code or Hermes after `npx skills remove`, run `fusen install` for it
again. Both keep the skill in the same place, so removing it takes away fusen's own copy too.

This covers the plugin or skill only. To update fusen itself, see [Update](../getting-started/#update).
