# Contributing

Thanks for helping. Bug reports, fixes and new agent drivers are all welcome. For a bigger change,
open an issue first so we can agree on the shape before you write it.

## Setup

You need Go (the version in `go.mod`), Node 22.18 or newer, Python 3.10 or newer (for the Hermes
plugin's lint and tests), and Google Chrome for the browser tests, on macOS or Linux.

```bash
npm ci        # the JavaScript checks
make tools    # golangci-lint, deadcode, govulncheck and ruff, into .tools/
make build    # dist/fusen
```

The docs site's address is never written in the code. Builds take it from `FUSEN_SITE_URL`, in
your environment or in a `.env` file at the top of the repo (git ignores it). The toolbar's fusen
mark links to it, and a build without it has no mark. The demo website's address is `FUSEN_DEMO_URL`,
which the docs site links to. The two project names are only for `make docs-deploy` and
`make demo-deploy`:

```bash
FUSEN_SITE_URL=https://docs.example/
FUSEN_DEMO_URL=https://demo.example/
CLOUDFLARE_PAGES_PROJECT=my-docs
CLOUDFLARE_DEMO_PROJECT=my-demo
```

`make release` refuses to run without the docs site's address, and `make docs-build` and
`make demo-build` without both. In GitHub Actions they come from repository variables.

The website can count its visitors with Google Analytics. The measurement ID is not in the code
either: `make docs-build` and `make demo-build` take it from `GA_MEASUREMENT_ID` the same way, and a build without it has
no analytics code and asks visitors nothing. In GitHub Actions it comes from a repository secret of
that name. `site/static/visits.js` decides who is counted and who is asked first. Only the website
and its demo have this; fusen itself and the pages it serves have none. If you change what fusen sends or what the
website counts, change the privacy page too (site/content/privacy.md).

The OAuth client IDs fusen logs in with are not in the code either: builds take them from
`FUSEN_CLOUDFLARE_CLIENT_ID` and `FUSEN_GITHUB_CLIENT_ID` the same way (see `scripts/ldflags.sh`).
A build without them asks you for `--client-id`; `make release` refuses to run. To make your own
clients, follow "Use your own OAuth client" in the docs (site/content/oauth-client.md).

Releases are signed. `make release` also needs `FUSEN_RELEASE_PUBLIC_KEY` and
`FUSEN_RELEASE_SIGNING_KEY`; `go run ./cmd/release-sign keygen` makes the pair (see
docs/updates.md). In GitHub Actions the first is a repository variable and the second a secret.

## Checks

```bash
make check    # Go and Python lint, race tests, and the JavaScript lint, format, types and tests
make e2e      # the page's own tests in a headless browser, against dist/fusen
make fmt      # format the Go and Python code
```

CI runs `make check`, `make e2e` and `make vuln`, which looks for known security holes in the
libraries. `make e2e-worker` runs the Worker in `wrangler dev`, and `make e2e-cloud` deploys a
throwaway Worker to a Cloudflare account you name (see the Makefile).

`make e2e-agents` runs the same tests, then real agents, in a terminal and as their desktop apps run
them. It clicks through the page as you would, and the model is a fake one, so it costs nothing to
run. It needs `tmux`, Chrome and the agents. To run one agent, use
`npx playwright test -c e2e/playwright.config.js --project=claude-terminal`.
[Its README](e2e/README.md) has the rest.

`make docs` shows the docs site on your machine, and `make demo` the demo, both with Hugo.
`make e2e-demo` clicks through the demo as it is deployed. If you change how the page looks, `make doc-shots`
takes the docs' screenshots again.

## Where things are

| Path               | What it is                                                                                                     |
| ------------------ | -------------------------------------------------------------------------------------------------------------- |
| `cmd/fusen`        | the binary                                                                                                     |
| `cmd/release-sign` | makes the release key pair and signs releases                                                                  |
| `internal/cli`     | the commands                                                                                                   |
| `internal/server`  | the local server: the owner API, guest links, publishing, the Worker sync                                      |
| `internal/store`   | pages and comments, one folder per page in `~/.fusen/pages`                                                    |
| `internal/agents`  | one driver per coding agent; [its README](internal/agents/README.md) says how to add one                       |
| `web/overlay`      | the comment layer in the browser                                                                               |
| `web/worker`       | the Cloudflare Worker that serves shared links                                                                 |
| `web/viewer`       | the viewer for pages published as gists                                                                        |
| `site`             | the docs site (Hugo)                                                                                           |
| `demo`             | the demo website: the real comment layer on a made-up report, with a stand-in for fusen's server and the agent |
| `e2e`              | end-to-end tests: the page in a browser, and real agents                                                       |
| `test`             | JavaScript tests, and the cases guest rules share                                                              |
| `scripts`          | what the Makefile runs: releases, tools, the docs' screenshots, the Cloudflare test                            |

## Rules

- **Linters stay strict.** Fix the code instead of silencing a check: no `nolint`,
  `eslint-disable` or `@ts-ignore`, and no loosening the configs. Unused code fails the
  lint too (`deadcode` for Go).
- **Errors are never dropped.** Return them with context, or show them to the user. An error you
  ignore on purpose gets a comment saying why that is safe, and code never judges an error by its
  message text: use typed or sentinel errors, or status or exit codes.
- **Tests never touch a real fusen.** Use a throwaway `FUSEN_HOME`, ports other than 4747–4749,
  and never your own Worker.
- **Saved data changes need a migration.** Append a step in `internal/store/migrate.go` (or
  `web/worker/schema.js` for the Worker); [docs/updates.md](docs/updates.md) has the rules.
- **Guest rules are written twice.** What a guest may send, see, reply to and ask exists in Go (wifi
  links) and in the Worker (Cloudflare links), and code cannot be shared. The shared cases in
  `test/rules/` run against both and are what keeps them in step: add a case when you change a rule.
- Keep it simple: refactor rather than patch around a problem, and say what changed and how you
  tested it in the pull request.

By contributing you agree that your work is released under the [MIT license](LICENSE).
