---
title: Privacy
lead: "What this website counts, and what fusen itself sends."
description: "What getfusen.dev counts with Google Analytics, how to turn that off, and what the fusen program sends and where."
---

## This website

It counts visits with Google Analytics, to see how many people come and which pages they read.

- **What Google gets:** the pages you open, the site you came from, your rough location, your browser
  and device, and things like scrolling, clicks on links to other sites, opening the demo, copying an
  install prompt or command and the agent you picked for it, and playing the film. Google processes
  this for us.
- **The demo** is counted the same way, along with which of its steps you finished. What you write in it
  is not sent to anyone.
- **Cookies:** `_ga` tells one visitor from another, and `_ga_` with an ID after it keeps track of a
  visit. Both last up to 2 years.
- **Who is asked first:** visitors in the European Economic Area, the UK and Switzerland. Until you
  say yes, nothing loads from Google and it sets no cookie. To find your country, the page asks
  Cloudflare, which hosts this website. If it can't tell, you are asked too.
- **Everyone else** is counted without being asked, and can turn it off here.
- **Do not track:** if your browser asks for this, you are not counted and not asked, and the box
  below stays off.

{{< count-visits >}}

Your answer holds for the demo too. It is kept in a cookie of ours, `fusen-count-visits`, for up to a
year after your last visit. Turning it off also removes Google's cookies.

## fusen itself

fusen runs on your computer. It has no server of its own and no analytics. This is what it sends, and
when:

- **Updates:** every 8 hours while it runs, fusen asks GitHub for the latest release. GitHub sees your
  IP address and your fusen version. Set `FUSEN_NO_UPDATE_CHECK=1` to turn this off. Installing and
  updating download fusen from GitHub too.
- **Your agent** gets the questions you ask it, and can read the comments on your pages. What it does
  with them is up to the agent.
- **Comments** are kept on your computer, with a small photo of the part they are about. A comment
  on something a script drew also keeps the page's text as the browser showed it, so its pin finds its place again.
  When you share the page on wifi or Cloudflare, the photo and that text go with the comment.
- **Connecting** Cloudflare or GitHub logs you in with them directly. The logins stay on your computer.
- **Sharing on wifi** sends the page, its comments and their photos straight from your computer to people
  on your network.
- **Sharing on Cloudflare** puts a copy of the page, its comments and their photos on a Worker in your own
  Cloudflare account. fusen stays connected to it to fetch new comments.
- **Sharing as a gist** puts a copy of the page, without comments or photos, in your own GitHub account. The link
  opens in gistpreview, which is someone else's website, unless you use
  [your own viewer](../sharing/#big-pages).

People who open a wifi or Cloudflare link get one cookie, so fusen knows which comments are theirs.
The name they type is kept with their comments.

A page your agent wrote can load things from other websites by itself, like fonts or scripts.

## Questions

[Open an issue on GitHub](https://github.com/souvikinator/fusen/issues). Issues are public.
