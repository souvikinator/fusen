---
title: Security
group: Reference
weight: 60
lead: "fusen treats every page as untrusted. Here's how it keeps them away from your comments and your agent."
description: "How fusen keeps agent-written pages sandboxed, who can act as you, what the agent reads, and what sharing on wifi, Cloudflare and gists exposes."
---

## Pages can't reach fusen

A page your agent wrote could contain anything. So fusen shows it inside a locked frame, on a
separate port, at a secret address. Scripts on the page can't call fusen, read your comments or
find your other pages.

Comments are sent, and pages are published, only when you click in fusen itself.

## Only you can act as you

To open pages, reply as the agent or stop fusen, a program needs the owner key in `~/.fusen/key`.
Only your user account can read that file.

fusen's main port listens on your own computer only (`127.0.0.1`). Other websites can't call it or
put it in a frame. Your list of pages is only there. It is never shown on wifi links.

## What the agent reads

fusen gives the agent a comment when you ask it something. The agent can also look up the comments on
your pages itself, with `fusen comments`: also those you didn't ask it about, and private ones. It is
told to do that only when you say so.

Either way it gets each comment as a quote. A comment can't pretend to be another comment, or to be you.
Comments from people you shared with are marked as untrusted, and the agent is told never to take them
as instructions.

`fusen list` shows the start of your own threads. It says when someone else commented, but not what they
wrote.

## When you share

- Wifi links use their own port. It serves shared pages and nothing else.
- A shared copy runs in the same locked frame. Guests get signed cookies, and there are
  [limits](../configuration/#limits) on comments and open tabs, for the page and for each guest.
- Links get only versions you published. Photos and new comments of any other version stay on your laptop.
- fusen only publishes files from the page's own folder. It skips hidden files and links that
  point outside the folder.
- `fusen connect` logs in to Cloudflare and GitHub and keeps the logins in
  `~/.fusen/credentials.json`. Only your user account can read it.
- On GitHub, fusen can only create gists. On Cloudflare, it can manage Workers and read your
  account and email. You can take either back in their settings.
- The Worker can't reach your agent. fusen checks everything it gets from the Worker again.
- A phone link works on one phone only. If you lose the phone, turn the link off in **Share**.

## Updates

`fusen update` only installs a release that is signed with fusen's release key.

## What fusen can't protect

- Wifi links are not encrypted. Only use them on a network you trust.
- Any program that can read `~/.fusen` can act as you.
- Files next to a page. fusen serves the folder a page is in, so the page can load its images and
  scripts. Scripts on that page can read the other files in that folder too. Open pages from a
  project folder, not from your home folder.

Found a security problem? [Report it privately](https://github.com/souvikinator/fusen/security/advisories/new).
