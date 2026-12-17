# Security

## Report a problem

Please don't open a public issue for a security problem. Report it privately:
[Report a vulnerability](https://github.com/souvikinator/fusen/security/advisories/new).

Say what you did, what happened and which version you ran (`fusen --version`). You'll get an
answer within a week. Fixes go into the next release, and the report is credited unless you'd
rather it wasn't.

Only the latest release gets fixes.

## What fusen protects

- **Pages are untrusted.** A page runs in a sandboxed frame on its own port. It can't call fusen,
  read comments or find other pages.
- **Other websites can't reach fusen.** The main port listens on `127.0.0.1` only and refuses
  requests from other sites.
- **Guests are untrusted.** People on a shared link can comment and nothing else. Their comments
  reach the agent marked as untrusted.
- **Logins stay local.** Cloudflare and GitHub logins are kept in `~/.fusen/`, readable only by
  your user account.

## What it doesn't

- **A page's own folder.** fusen serves the folder a page is in, so the page can load its images
  and scripts. Open pages from a project folder, not from your home folder.

The [security docs](https://getfusen.pages.dev/security/) explain each of these.
