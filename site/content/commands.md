---
title: Commands
group: Reference
weight: 50
lead: "Every fusen command, grouped by what you use it for."
description: "Reference for every fusen CLI command: open and reply for agents, pages, sharing on Cloudflare and gists, installing agent hooks, doctor and update."
aliases: ["/cli/"]
---

Add `--help` to any command to see how to use it.

## For agents

Your agent runs these. You rarely type them yourself.

| Command                                                            | What it does                 |
| ------------------------------------------------------------------ | ---------------------------- |
| `fusen open <file> [--title] [--session] [--agent] [--no-browser]` | Show a page for review       |
| `fusen reply <comment-id> <text>`                                  | Answer a thread as the agent |

Only the session that last opened a page can reply on it.

## Pages

| Command                  | What it does                                             |
| ------------------------ | -------------------------------------------------------- |
| `fusen list [--all]`     | Pages and open threads                                   |
| `fusen comments [--all]` | Every comment in full, with replies and resolved threads |

Inside an agent session, both show that session's own pages. With `--all` they show every page.

## Sharing

| Command                                                                                   | What it does                      |
| ----------------------------------------------------------------------------------------- | --------------------------------- |
| `fusen shares [revoke <id>]`                                                              | List wifi links, or turn one off  |
| `fusen connect cloudflare [--name N] [--account ID] [--client-id ID] [--yes] [--replace]` | Log in and set up your Worker     |
| `fusen disconnect cloudflare [--turn-off \| --keep]`                                      | Forget the Worker and the login   |
| `fusen connect gist [--client-id ID]`                                                     | Log in to GitHub to publish gists |
| `fusen disconnect gist`                                                                   | Forget the GitHub login           |
| `fusen viewer [set <url> \| reset \| export <dir>]`                                       | Where gist links open             |

More in [Share with Cloudflare](../share-cloudflare/), [GitHub gist](../sharing/#github-gist) and
[Use your own OAuth client](../oauth-client/).

## Setup and upkeep

| Command                                          | What it does                                                                        |
| ------------------------------------------------ | ----------------------------------------------------------------------------------- |
| `fusen install [--dry-run]`                      | Find your agents and ask before connecting them                                     |
| `fusen install <agent\|all> [--dry-run]`         | Connect claude, codex, opencode, pi, omp or hermes, or all it finds, without asking |
| `fusen doctor`                                   | Check everything and say what is missing                                            |
| `fusen update [--yes]`                           | Update fusen, its agents and your Worker                                            |
| `fusen serve` / `fusen stop`                     | Run fusen in this terminal / stop it                                                |
| `fusen version`                                  | Print the version                                                                   |
| `fusen completion <bash\|zsh\|fish\|powershell>` | Print a shell completion script                                                     |

Environment variables and files are on [Settings](../configuration/).
