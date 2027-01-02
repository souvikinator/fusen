---
title: Settings and environment variables
linkTitle: Settings
group: Reference
weight: 55
lead: "What you can change in settings.json, every environment variable, and the files fusen keeps."
description: "Configure fusen: settings.json for share limits, the gist viewer and your own OAuth clients, environment variables, and the files it keeps in ~/.fusen."
---

## settings.json

fusen keeps your settings in `~/.fusen/settings.json`. Commands write most of it for you, so you
rarely edit it by hand. Here is a full example:

```json
{
  "limits": {
    "commentsPerMinute": 300,
    "commentsPerPage": 5000,
    "tabsPerPage": 5000,
    "commentsPerGuestPerMinute": 40,
    "commentsPerGuest": 500,
    "tabsPerGuest": 20
  },
  "gistViewer": "https://me.github.io/viewer/",
  "clients": { "cloudflare": "<client id>", "gist": "<client id>" }
}
```

| Key          | What it sets                                         | Written by                  |
| ------------ | ---------------------------------------------------- | --------------------------- |
| `limits`     | How much one shared page takes. [See below](#limits) | You                         |
| `gistViewer` | Where gist links open                                | `fusen viewer set`          |
| `clients`    | [Your own OAuth clients](../oauth-client/)           | `fusen connect --client-id` |

## Limits

These keep one shared page from getting more traffic than it can take, and keep one guest from
using it all up. The defaults fit Cloudflare's free plan. On a paid plan, or on wifi, you can
raise them in `settings.json`. They apply to wifi and Cloudflare links alike, and never to you.

| Key                         | Default | Limits                                   |
| --------------------------- | ------- | ---------------------------------------- |
| `commentsPerMinute`         | 120     | Comments a shared page takes a minute    |
| `commentsPerPage`           | 2000    | Comments on one shared page in all       |
| `tabsPerPage`               | 1000    | Guest tabs open on one page              |
| `commentsPerGuestPerMinute` | 20      | Comments one guest can post a minute     |
| `commentsPerGuest`          | 200     | Comments one guest can have on one page  |
| `tabsPerGuest`              | 10      | Tabs one guest can have open on one page |

A guest who opens one tab too many is asked to close one. Their other tabs stay open.

## Environment variables

| Variable                   | Default        | Sets                                          |
| -------------------------- | -------------- | --------------------------------------------- |
| `FUSEN_PORT`               | `4747`         | fusen's own port                              |
| `FUSEN_CONTENT_PORT`       | `4749`         | Where pages are served                        |
| `FUSEN_GUEST_PORT`         | `4748`         | Wifi links                                    |
| `FUSEN_HOME`               | `~/.fusen`     | Where data lives                              |
| `FUSEN_SESSION`            |                | The agent session (like `--session`)          |
| `FUSEN_NO_BROWSER`         |                | Don't open a browser                          |
| `FUSEN_LISTEN_WAIT`        | 23 hours       | Seconds fusen listens after your last message |
| `FUSEN_INSTALL_DIR`        | `~/.local/bin` | Where the install script puts fusen           |
| `FUSEN_UPDATE_URL`         | GitHub         | Where releases are looked up                  |
| `FUSEN_NO_UPDATE_CHECK=1`  |                | Never look for a release by itself            |
| `CLOUDFLARE_API_TOKEN`     |                | A Cloudflare token instead of logging in (CI) |
| `GITHUB_TOKEN`, `GH_TOKEN` |                | A GitHub token instead of logging in (CI)     |
| `NO_COLOR`, `ACCESSIBLE=1` |                | Plain text output, no spinner or picker       |

## Files in ~/.fusen

| File                                    | Holds                                                             |
| --------------------------------------- | ----------------------------------------------------------------- |
| `pages/<page-id>/page.json`             | One page, with its threads and links                              |
| `pages/<page-id>/versions/`             | The page's published copies                                       |
| `pages/<page-id>/photos/`               | Photos of the parts people commented on                           |
| `pages/<page-id>/readings/`, `sources/` | The page's text and earlier files, so pins find their place again |
| `key`                                   | The owner key that proves it's you. Readable only by you          |
| `settings.json`                         | [Your settings](#settingsjson)                                    |
| `cloudflare.json`                       | Your Worker                                                       |
| `credentials.json`                      | Your Cloudflare and GitHub logins. Readable only by you           |
| `update.json`                           | The latest release fusen saw                                      |
| `update-status.json`, `update.log`      | The last update                                                   |
| `server.log`                            | fusen's log                                                       |
