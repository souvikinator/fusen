<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/banner-dark.png">
    <img src="assets/brand/banner-light.png" alt="fusen" width="100%">
  </picture>
</p>

<h1 align="center">Your team and your agent,<br>on the same page.</h1>

<p align="center">
  An agent-agnostic, collaborative comment layer on top of artifacts and HTML reports.<br>
  You point at what should change. Your agent fixes the file.<br>
  Share a link, and your team comments on the same page.
</p>

<p align="center">
  <a href="https://getfusen.dev/getting-started/"><b>Get started</b></a> ·
  <a href="https://getfusen.dev/">Website</a> ·
  <a href="https://getfusen.dev/introduction/">Docs</a>
</p>

https://github.com/user-attachments/assets/989f8bcd-1c62-4eb7-ac9d-cc95ddd964c8

## Install

On macOS or Linux:

```bash
curl -fsSL https://getfusen.dev/install.sh | sh
```

It installs fusen, finds your agents and asks before it connects them. Restart your agent, then ask it for a page:

> Write the checkout RCA as rca.html and open it with fusen.

You can also start with the [plugin for Claude Code, Codex, Hermes and Pi, or the skill for other agents](https://getfusen.dev/plugin/).

## How it works

1. **Your agent writes a page.** It opens in your browser, with fusen's toolbar on it.
2. **You point at what's wrong.** Press **C** and click anything, or select some text.
3. **You ask your agent right there.** The comment goes to the session that wrote the page.
4. **The agent fixes the file.** The page reloads, shows what changed, and the answer is under your comment.

![Commenting on a page; Claude Code edits the file and replies in the thread.](assets/readme/agent-claude.gif)

## Share it with your team

Click **Share**, pick a place and send the link. People open it in their browser. They don't need an
account, and they don't need fusen.

| Share on        | Who can open it                                    | Can they comment? |
| --------------- | -------------------------------------------------- | ----------------- |
| **Your wifi**   | Anyone on your network, while your laptop is on    | Yes               |
| **Cloudflare**  | Anyone with the link, even when your laptop is off | Yes               |
| **GitHub gist** | Anyone with the link                               | No, read only     |

Cloudflare runs in your own account, and the free plan is enough.

- **Talk it through.** Comments and replies show up right away, for everyone on the link.
- **You decide what the agent does.** People on the link can't ask it anything. Only you can.
- **Ask in private.** Check something with the agent first, and make the answer public if you want to.
- **Publish when it's ready.** People see a copy. It changes only when you press **Publish**.

![Two people commenting on a shared page.](assets/readme/collab-talk.gif)

## Works with your agent

| Agent                                            | Set it up with           |
| ------------------------------------------------ | ------------------------ |
| [Claude Code](https://getfusen.dev/claude-code/) | `fusen install claude`   |
| [Codex](https://getfusen.dev/codex/)             | `fusen install codex`    |
| [OpenCode](https://getfusen.dev/opencode/)       | `fusen install opencode` |
| [Pi](https://getfusen.dev/pi/)                   | `fusen install pi`       |
| [oh-my-pi](https://getfusen.dev/pi/)             | `fusen install omp`      |
| [Hermes](https://getfusen.dev/hermes/)           | `fusen install hermes`   |

fusen never calls a model itself. Your comments arrive in your agent's own session, on the plan or
key you already use. [Agents](https://getfusen.dev/agents/) lists the versions it needs.

## Your pages stay yours

fusen is one program on your laptop, with no account. Your pages stay there until you share one.
[Security](https://getfusen.dev/security/) explains how pages are kept away from your comments and
your agent.

---

<p align="center">
  <a href="https://getfusen.dev/introduction/">Docs</a> ·
  <a href="CONTRIBUTING.md">Contributing</a> ·
  <a href="SECURITY.md">Security</a> ·
  <a href="LICENSE">MIT</a>
</p>
