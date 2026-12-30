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

fusen runs on macOS and Linux. Run this in a terminal:

```bash
{{< install-command >}}
```

It puts fusen in `~/.local/bin`, with no sudo. Then it lists the agents it finds on your computer and
asks before it connects them.

</li>
<li>

### Restart your agent

It loads fusen when it starts. In Codex, also open `/hooks` and trust fusen's hooks.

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

## Other ways to install

**With your agent.** Paste this into your coding agent:

> {{< agent-prompt >}}

The agent installs fusen and connects itself. It shows you what will change and asks first.

**In a script.** End the command with an agent's name and it asks nothing:

```bash
{{< install-command >}} -s -- claude   # or codex, opencode, pi, omp, hermes, all
```

**From source.** You need Go 1.27 or newer.

```bash
git clone https://github.com/souvikinator/fusen && cd fusen
make build && mkdir -p ~/.local/bin && cp dist/fusen ~/.local/bin/
~/.local/bin/fusen install
```

> A build from source can do everything except share on Cloudflare or as a gist. For those, make
> [your own OAuth client](../oauth-client/).

**From inside your agent.** Add fusen as a [plugin or skill](../plugin/) first. The agent then tells you
how to install fusen when it writes a page.

## Connect an agent later

Said no when the installer asked, or added an agent since?

```bash
fusen install          # finds your agents and asks
fusen install claude   # only that one, without asking
```

To see what this changes before it runs, add `--dry-run`. [Agents](../agents/) lists what each agent
gets.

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
