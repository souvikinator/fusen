---
title: Share with Cloudflare
linkTitle: Cloudflare
group: Sharing
weight: 30
lead: "Put pages on your own Cloudflare account. The links work anywhere, even when your laptop is off."
description: "Share agent-written pages anywhere with fusen and a Cloudflare Worker in your own account, free plan included: connect, deploy, comment live, use it in CI."
---

fusen has no server of its own. Your pages go on a small Worker in **your** Cloudflare account. The
free plan is enough.

## Connect

<ol class="steps">
<li>

### Run connect

```bash
fusen connect cloudflare
```

</li>
<li>

### Allow fusen

Your browser opens a Cloudflare page. Check that it shows the right account, allow fusen, and go
back to the terminal.

</li>
<li>

### Choose an account and a name

If you have more than one Cloudflare account, fusen asks which one. Then it asks what to call the
Worker.

</li>
<li>

### Say yes

fusen asks once more, then sets up the Worker. If a Worker with that name already exists, fusen
stops and leaves it alone.

</li>
</ol>

That's it. In [Share](../sharing/), **Cloudflare** now works, and so does
[On my phone](../phone/).

To skip the questions, pass `--account <id>`, `--name <name>` and `--yes`. To replace a Worker that
has the same name, add `--replace`.

## What fusen can do in your account

| Permission       | Why fusen needs it               |
| ---------------- | -------------------------------- |
| Workers Admin    | To set up and update your Worker |
| Account Settings | To read your account             |
| Memberships      | To list your accounts            |
| User Details     | To show which login you used     |
| Offline access   | To keep you logged in            |

You can take this back at any time. In Cloudflare, go to **My Profile → Access Management →
Connected Applications**.

## How comments reach you

People comment on the link. Their comments wait on the Worker until fusen on your laptop fetches
them. Nothing is lost while your laptop sleeps.

When a link expires, the Worker deletes the page. Comments that fusen hasn't fetched yet wait there for
30 more days, with their photos.

The Worker can't talk to your agent. Only fusen on your laptop can.

## Updates

`fusen update` updates the Worker too. You don't need to do anything.

## Switch accounts or disconnect

```bash
fusen disconnect cloudflare
```

fusen forgets the Worker and logs you out. If some links still work, it stops, lists them, and
asks you to run it again with one of these:

- `--turn-off` turns the links off first.
- `--keep` leaves them working.

Do this before you connect a different Cloudflare account.

## Without a browser

On a server or in CI, set `CLOUDFLARE_API_TOKEN` to a token that can edit Workers. fusen uses it
and skips the login.

## Company accounts

Some companies only allow their own apps to log in. In that case,
[use your own OAuth client](../oauth-client/).
