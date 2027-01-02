---
title: Share a page
group: Sharing
weight: 10
lead: "Put a copy of a page online and send the link. Nobody needs an account to open it."
description: "Share an agent-written HTML page with fusen: publish a copy on your wifi, your own Cloudflare Worker or a secret GitHub gist, and update it any time."
aliases: ["/share-gist/"]
---

{{< shot name="share-panel" alt="The Share panel: a live wifi link with its QR code, Cloudflare and GitHub gist" narrow="true" >}}

## Choose where it goes

Click **Share** on the toolbar. You can put the copy in three places:

|                                        | Who can open it        | Can they comment? | What you need                   |
| -------------------------------------- | ---------------------- | ----------------- | ------------------------------- |
| [**Wifi**](#wifi)                      | Anyone on your network | Yes               | Your laptop on and awake        |
| [**Cloudflare**](../share-cloudflare/) | Anyone, anywhere       | Yes               | `fusen connect cloudflare` once |
| [**GitHub gist**](#github-gist)        | Anyone with the link   | No                | `fusen connect gist` once       |

Not sure? Use wifi for people in the same room, and Cloudflare for everyone else.

## Publish

<ol class="steps">
<li>

### Turn a place on

In **Share**, flip the switch next to the place you want. If you haven't connected that place yet,
Share shows the command to run first.

</li>
<li>

### Check what goes out

fusen shows what it will publish. Choose how long the link should work. If fusen finds something
that looks like a secret, like a password or a key, it lists it. Tick the box to publish anyway.

fusen only reads the page's own folder, and it skips hidden files. A frame that shows another
page from the folder (an `<iframe>`) stays empty in the copy. Frames from other sites still work.

</li>
<li>

### Press Turn on

You get a link and a QR code. Send the link to anyone. It works for 7 days unless you chose
something else. Links are long and random, so nobody can guess one.

</li>
</ol>

To see what people can do on the link, read [Review with others](../collaborate/).

## Publish an update

The link shows a copy. When the page changes, the copy stays the same until you publish again.

fusen tells you when the copy is behind: the Share icon gets a dot, and a small bar next to the
toolbar counts the changes. Press **Publish update** to send the new version to every place that is
on. People who have the link open see the page change, with the new parts lit up for a moment.

If one place can't take the update, the others still get it. Share says which place is behind and
what went wrong. Fix that, then press **Publish update** again to send it only there.

Turning on another place later shares the version that is already out, not changes you haven't
published yet.

## Comments and photos

Wifi and Cloudflare links show the comments on the page, with
[photos of the parts they are about](../reviewing/#before-and-after). A gist shows neither.

- Links get photos only of versions you published. Photos of other versions stay on your laptop.
- A new comment on a version you haven't published yet stays on your laptop too. It goes out when you
  publish, unless you resolved it before.
- When someone comments on a link, their browser takes the photo and sends it right after the comment.

## Wifi

A link for people on the same network as you. Phones can scan the QR code.

- Your laptop has to stay on and awake.
- The link works only on the network it was made on. On another network, Share says it's paused:
  press **Share on this network** for a link there. The first link works again when you're back.
- If your laptop gets a new address on the same network, links you shared before stop working.
  Share says so: send the new link.
- Wifi links are not encrypted. Use them only on a network you trust.

## GitHub gist

A gist is read-only: people can read the page but not comment. Gists are secret, which means
only people with the link can find them.

<ol class="steps">
<li>

### Connect GitHub, once

```bash
fusen connect gist
```

fusen shows a short code and opens GitHub. Type the code there and allow fusen. fusen can only
create gists, nothing else.

</li>
<li>

### Publish

In **Share**, flip the **GitHub gist** switch and press **Turn on**.

</li>
</ol>

### Big pages

Gist links open in a site called gistpreview, which shows pages up to about 1 MB. For bigger pages,
put fusen's viewer on your own site, for example GitHub Pages:

```bash
fusen viewer export ~/code/me.github.io/viewer   # push it, then:
fusen viewer set https://me.github.io/viewer/
```

`fusen viewer reset` goes back to gistpreview. `fusen disconnect gist` logs you out of GitHub. Gists
you already made stay up, and Share says that updates don't reach them until you connect again.
On a server or in CI, set `GITHUB_TOKEN` and fusen skips the login.

## Turn a link off

Flip the place's switch off. fusen asks you first. In a terminal, `fusen shares` lists your wifi
links and `fusen shares revoke <id>` turns one off.

## Download the page

The download icon at the top of **Share** saves the page as one HTML file, the same copy a
publish makes: its styles, images and scripts are inside, so it opens anywhere. If the secrets
check finds something, you tick that you checked first. Send it any way you like.

## Limits

One shared page takes up to 120 comments a minute and 2000 in total, and up to 1000 guest tabs
can have it open at once. One guest gets up to 20 comments a minute, 200 comments and 10 open
tabs on a page, so nobody can use up the page for everyone else. To raise these, see
[Settings](../configuration/#limits).
