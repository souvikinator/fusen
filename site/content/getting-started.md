---
title: Get started
group: Start
weight: 10
lead: "Install fusen, connect your agent and review your first page. It takes about five minutes."
description: "Install fusen on macOS or Linux, connect Claude Code, Codex, OpenCode, Pi, oh-my-pi or Hermes, and review your first agent-written HTML page with comments."
aliases: ["/quickstart/", "/install/"]
---

<ol class="steps">
<li>

### Install fusen

fusen runs on macOS and Linux. Pick one way.

**In a terminal.** This is the quickest. It needs no sudo and puts fusen in `~/.local/bin`.

```bash
{{< install-command >}}
```

Then it lists the agents it finds on your computer and asks before it connects them.

**With your agent.** Paste this into your coding agent:

> {{< agent-prompt >}}

The agent installs fusen and connects itself, and asks you first.

**From source.** You need Go 1.27 or newer.

```bash
git clone https://github.com/souvikinator/fusen && cd fusen
make build && mkdir -p ~/.local/bin && cp dist/fusen ~/.local/bin/
```

> A build from source can do everything except share on Cloudflare or as a gist. For those, make
> [your own OAuth client](../oauth-client/).

</li>
<li>

### Restart your agent

It loads fusen when it starts. In Codex, also open `/hooks` and trust fusen's hooks.

Said no, built from source, or added an agent later? Connect with:

```bash
fusen install          # finds your agents and asks
fusen install claude   # or codex, opencode, pi, omp, hermes: only that one, without asking
```

To see what this changes before it runs, add `--dry-run`. [Agents](../agents/) lists what each agent
gets.

</li>
<li>

### Ask for a page

Ask your agent for anything as HTML:

> Write the checkout RCA as rca.html and open it with fusen.

The page opens in your browser, with the fusen toolbar at the bottom.

</li>
<li>

### Comment and ask

Select some text, or press <kbd>C</kbd> and click anything. Write what should change. Then click
the arrow on the send button, pick **Ask agent**, and send.

{{< shot name="ask" alt="The send button's menu: Comment, Ask agent, and Ask agent privately" narrow="true" >}}

</li>
<li>

### Watch it change

The agent fixes the file. The page reloads, and the agent's answer shows under your comment. When
you're happy, close the thread with ✓.

{{< shot name="thread" alt="A comment on “2.4 s” with the agent's answer in the thread" >}}

</li>
</ol>

## Or start with the plugin

You can also start from inside your agent. Add fusen as a plugin or skill, and the agent tells you how
to install and connect fusen when it writes a page. Done the steps above? Then you don't need it.

```bash
# Claude Code: type this in a session
/plugin install fusen --marketplace souvikinator/fusen

# Codex
codex plugin marketplace add souvikinator/fusen
codex plugin add fusen@fusen

# Hermes
hermes plugins install fusen-comments --enable

# Pi
pi install npm:pi-fusen

# OpenCode and oh-my-pi
npx skills add souvikinator/fusen -g
```

[Plugin and skill](../plugin/) has the details.

## Check it works

```bash
fusen doctor
```

It checks fusen, your agents and sharing, and tells you what to fix.

## Update

fusen checks for a new version a few times a day. When there is one, **Update fusen** shows in the
page's **⋯** menu. You can also run:

```bash
fusen update
```

This updates fusen, your agents' hooks and your Cloudflare Worker in one go. Pages you have open say
"fusen is updating…", then ask you to reload. If a step fails, fusen puts everything back. To stop the
checks, set `FUSEN_NO_UPDATE_CHECK=1`.

## Next

- [Review a page](../reviewing/): comments, the toolbar and the keys.
- [Share a page](../sharing/) with other people, or [open it on your phone](../phone/).
- Something not working? See [Troubleshooting](../troubleshooting/).
