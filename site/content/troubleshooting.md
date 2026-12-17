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

**What you see:** the dot at the end of the toolbar is grey, or a thread stays on
`Waits for the agent`.

**Why:** no agent is listening for your comments.

**Fix:** run `fusen install <agent>` and restart the agent. If the agent is in the middle of a
task, wait for it to finish. Your questions are saved and reach the agent later.

## The page doesn't reload

The agent may have written its changes to a different file. Ask it to run `fusen open` on that
file.

## A shared link doesn't open

| What you see                               | What to do                                                       |
| ------------------------------------------ | ---------------------------------------------------------------- |
| "Works only on the network it was made on" | You changed networks. Share the page again                       |
| A phone can't open a wifi link             | Some networks block this. Use [Cloudflare](../share-cloudflare/) |
| A gist page is cut off                     | The page is too big. See [Big pages](../sharing/#big-pages)      |
| "Your Worker no longer knows fusen"        | Run `fusen connect cloudflare` again                             |
| "Already opened on another device"         | Press **New code** under **On my phone** in Share                |

## Logging in to Cloudflare or GitHub fails

Most often, an earlier login is still open and holds port 8976. Close it and run `fusen connect`
again.

If you use your own OAuth client, see the table in [Check it](../oauth-client/#check-it).

## Logs

fusen writes its log to `~/.fusen/server.log`.

To restart fusen, run `fusen stop`. It starts again the next time an agent runs `fusen open`.
