---
title: Share an HTML page your agent made
linkTitle: Share without a login
searchTitle: "Share a Claude Code page without a login"
group: Guides
weight: 40
lead: "Your agent made a page and a colleague should see it. Here are the ways to send it, and which ones let people comment."
description: "Ways to send an HTML page that Claude Code, Codex or another agent made: which links open without a login, and which let people outside comment."
---

An HTML file is easy to make and awkward to send. Chat apps often show its code instead of the page. These
are your options:

| Way to share                                                                       | Opens without a login           | People can comment                |
| ---------------------------------------------------------------------------------- | ------------------------------- | --------------------------------- |
| Send the file                                                                      | Yes, if they open it themselves | No                                |
| [Claude artifact](https://code.claude.com/docs/en/artifacts), in your organization | No, they sign in to claude.ai   | Yes, on Team and Enterprise plans |
| Claude artifact, public link                                                       | Yes                             | No                                |
| fusen, on your wifi                                                                | Yes                             | Yes                               |
| fusen, on your Cloudflare account                                                  | Yes, anywhere                   | Yes                               |
| fusen, as a GitHub gist                                                            | Yes, anywhere                   | No                                |

On Team and Enterprise plans, public links to artifacts are off until an owner turns them on.

## People outside your company

This is where it often gets stuck: a client or a freelancer isn't in your Claude organization, and a
public link doesn't let them comment.

fusen is an agent-agnostic, collaborative comment layer on top of artifacts and HTML reports. People open
your link, type a name and comment. They don't need an account, and there is nothing to install.

## Share a page with fusen

[Install fusen](../getting-started/) and have your agent open the page with it. Then:

1. Click **Share** on the toolbar.
2. Pick **Same wifi** for people in the room, or **Cloudflare** for everyone else. Cloudflare needs
   `fusen connect cloudflare` once. It uses your own account, and the free plan is enough.
3. Press **Turn on** and send the link.

{{< shot name="share-panel" alt="The Share panel: a live wifi link with its QR code, Cloudflare and GitHub gist" narrow="true" >}}

## Before you send it

- **It's a copy.** People see the version you published until you press **Publish update**.
- **fusen looks for secrets.** If something looks like a password or a key, it tells you before
  publishing.
- **Links end.** They work for 7 days unless you choose something else, and you can turn one off any time.
- **People on the link can't ask your agent.** Only you can.

Every step is in [Share a page](../sharing/). What people see on the other side is in
[Review with others](../collaborate/).

Checked on 28 December 2026 against Anthropic's
[page about artifacts](https://code.claude.com/docs/en/artifacts).
