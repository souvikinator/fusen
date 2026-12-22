# Contributing

Thanks for helping. Bug reports, fixes and new agent drivers are all welcome. For a bigger change,
open an issue first so we can agree on the shape before you write it.

## Setup

You need Go (the version in `go.mod`), Node 22.18 or newer, Python 3.10 or newer (for the Hermes
plugin's lint and tests), and Chrome or Chromium for the browser tests, on macOS or Linux (set `CHROME` to its path if it isn't found).

```bash
npm ci        # the JavaScript checks
make tools    # golangci-lint, deadcode, govulncheck and ruff, into .tools/
make build    # dist/fusen
```

The docs site's address is never written in the code. Builds take it from `FUSEN_SITE_URL`, in
your environment or in a `.env` file at the top of the repo (git ignores it). The toolbar's fusen
mark links to it, and a build without it has no mark. `CLOUDFLARE_PAGES_PROJECT` is only for
`make docs-deploy`:

```bash
FUSEN_SITE_URL=https://docs.example/
CLOUDFLARE_PAGES_PROJECT=my-docs
```

`make release` and `make docs-build` refuse to run without the address. In GitHub Actions both
come from repository variables.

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
make e2e      # the whole review loop in a headless browser, against dist/fusen
make fmt      # format the Go and Python code
```

CI runs `make check` and `make e2e`. `make e2e` uses ports 4797 to 4799; set `E2E_PORT` to move them. `make e2e-worker` runs the Worker in `wrangler dev`, and
`make e2e-cloud` deploys a throwaway Worker to a Cloudflare account you name (see the Makefile).

`make e2e-agents` runs the page's own tests, then real agents in a terminal against a fake model, so it costs nothing to
run, and clicks through the page as you would. It needs `tmux`, Chrome and every agent fusen supports. To run one agent,
use `npx playwright test -c e2e/playwright.config.js --project=claude-terminal`. [Its README](e2e/README.md) has the rest.

## Where things are

| Path              | What it is                                                                               |
| ----------------- | ---------------------------------------------------------------------------------------- |
| `cmd/fusen`       | the binary                                                                               |
| `internal/cli`    | the commands                                                                             |
| `internal/server` | the local server: the owner API, guest links, publishing, the Worker sync                |
| `internal/store`  | pages and comments, one folder per page in `~/.fusen/pages`                              |
| `internal/agents` | one driver per coding agent; [its README](internal/agents/README.md) says how to add one |
| `web/overlay`     | the comment layer in the browser                                                         |
| `web/worker`      | the Cloudflare Worker that serves shared links                                           |
| `web/viewer`      | the viewer for pages published as gists                                                  |
| `site`            | the docs site (Hugo)                                                                     |
| `e2e`             | End-to-end tests with real agents                                                        |
| `test`, `scripts` | JavaScript tests and the browser end-to-end scripts                                      |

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
