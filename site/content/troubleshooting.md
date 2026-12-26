---
title: Troubleshooting
group: Reference
weight: 70
lead: "Run fusen doctor first. It tells you what is missing."
description: "Fix common fusen problems: the agent is not connected, a thread waits for the agent, the page does not reload, shared links and Cloudflare or GitHub login."
---

Start here. It checks everything and tells you what is missing:

```bash
fusen doctor
```

## The agent isn't connected

**What you see:** the dot at the end of the toolbar is an empty grey ring, or a thread stays on
`Waits for the agent`. A red ring means fusen itself isn't running: send your agent any
message, which starts it, and see [Logs](#logs) if that doesn't help.

**Why:** no agent is listening for your comments.

**Fix:** run `fusen install <agent>` and restart the agent. The [plugin or skill](../plugin/) alone
doesn't connect it. If the agent is in the middle of a task, wait for it to finish. Your questions are
saved and reach the agent later.

In a desktop app, send the session any message: fusen listens again. In the Codex app, also check
that fusen's hooks are trusted under **Settings > Hooks**.

## The page doesn't reload

The agent may have written its changes to a different file. Ask it to run `fusen open` on that
file.

## A shared link doesn't open

| What you see                                           | What to do                                                           |
| ------------------------------------------------------ | -------------------------------------------------------------------- |
| "Paused: made on another network"                      | Press **Share on this network** in Share, or go back to that network |
| A phone can't open a wifi link                         | Some networks block this. Use [Cloudflare](../share-cloudflare/)     |
| A gist page is cut off                                 | The page is too big. See [Big pages](../sharing/#big-pages)          |
| A Cloudflare link has a problem                        | See [below](#a-cloudflare-link-has-a-problem)                        |
| "This phone link was already opened on another device" | Press **New code** under **On my phone** in Share                    |

## A Cloudflare link has a problem

Run this first. It checks that your Worker is up, runs this fusen and still knows fusen:

```bash
fusen doctor
```

| What Share says                                                               | Why                                                                         | What to do                                                                                                                                                                  |
| ----------------------------------------------------------------------------- | --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "Your Worker no longer has this page"                                         | The Worker was deleted or deployed afresh                                   | Turn Cloudflare off and on in Share. The page goes up again, with a new link                                                                                                |
| "fusen lost access to your Worker, so updates and comments don't get through" | fusen isn't connected to the Worker anymore, or the Worker's secret changed | Run `fusen connect cloudflare` again                                                                                                                                        |
| "This link is on another Worker, so updates and comments can't reach it"      | You connected a different Worker since you shared it                        | Connect that Worker again to keep the link and its comments. Otherwise the next update you publish goes to this Worker, with a new link; the old one works until it expires |

A link that expired turns off by itself. Turn it on again to bring back the same link.

## Logging in to Cloudflare or GitHub fails

Most often, an earlier login is still open and holds port 8976. Close it and run `fusen connect`
again.

If a login expired, run `fusen connect cloudflare` or `fusen connect gist`. It logs you in again.
If the token comes from `CLOUDFLARE_API_TOKEN` or `GITHUB_TOKEN`, replace the token instead.

If you use your own OAuth client, see the table in [Check it](../oauth-client/#check-it).

## Logs

fusen writes its log to `~/.fusen/server.log`.

To restart fusen, run `fusen stop`. It starts again with the next message you send to an agent.
