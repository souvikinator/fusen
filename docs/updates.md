# Updates

How fusen updates itself, the Worker and everything that depends on the version, as one step that
either finishes or leaves the old version exactly as it was.

## Versions

- A release is a git tag `vMAJOR.MINOR.PATCH`. Its builds carry that version
  (`-ldflags "-X main.version=v1.2.3"`).
- Any other build is a development build (`dev`, `dev-<revision>`). Development builds never look
  for updates and `fusen update` refuses to run on them.

## Releases

`make release VERSION=v1.2.3` builds into `dist/release/v1.2.3/`. It needs the docs site's address
(`FUSEN_SITE_URL`), the two OAuth client IDs (`FUSEN_CLOUDFLARE_CLIENT_ID`, `FUSEN_GITHUB_CLIENT_ID`)
and the release key pair below, and stops if one is missing. It makes:

- `fusen_1.2.3_<os>_<arch>.tar.gz` for darwin and linux, amd64 and arm64. Each archive holds one
  file, `fusen`. Builds use `CGO_ENABLED=0 -trimpath`.
- `checksums.txt`: one `<sha256>  <archive name>` line per archive.
- `checksums.txt.sig`: the ed25519 signature of `checksums.txt`, in base64.

Every build carries the public half of the release key (`FUSEN_RELEASE_PUBLIC_KEY`, see
`scripts/ldflags.sh`). `fusen update` only installs a release whose `checksums.txt` is signed with
the private half, so a changed archive or a changed `checksums.txt` is refused. A build without
the key refuses to update. The first install is different: `install.sh` checks the sha256 only,
so it trusts GitHub over HTTPS.

To make the key pair, run `go run ./cmd/release-sign keygen` once. Save the `public` value as the
repository variable `FUSEN_RELEASE_PUBLIC_KEY` and the `private` value as the repository secret
`FUSEN_RELEASE_SIGNING_KEY`. `make release` needs both, and stops if they are not a pair. A fork
makes its own pair: its builds then only accept its own releases.

To publish one, run the `release` workflow by hand from main (Actions > release > Run workflow)
with the version. It builds these files, tags the commit and publishes them as the GitHub release.

It releases the newest commit on main, and only if the `ci` workflow passed there for that commit. If
`ci` is still running, the release waits for it. If `ci` failed or was cancelled, re-run it (Actions >
ci > the run > Re-run jobs), then run the release again. A commit whose message has `[skip ci]` gets no
`ci` run, so merge another commit and release that one.

The plugin has the same version. Before a release, set it in `plugins/fusen/plugin.json` and run
`make plugin-packages`. If the plugin's text changed since the last release, publish it after the
release too. The plugin's README names one release with its
checksums. An older one still works, because `fusen update` brings it up to date, so raise it when you
publish the plugin again.

- **Pi**: `npm publish dist/pi-fusen`.
- **Hermes**: open a pull request on `NousResearch/hermes-agent` that sets `sha` and `version` in
  `plugin-catalog/fusen-comments.yaml`. `sha` is the release's commit.

## Where fusen looks

`https://api.github.com/repos/souvikinator/fusen/releases/latest`, the GitHub releases API.

- `FUSEN_UPDATE_URL` replaces `https://api.github.com/repos/souvikinator/fusen`, so fusen reads
  `$FUSEN_UPDATE_URL/releases/latest`. Tests point it at a local release server; forks at theirs.
- `FUSEN_NO_UPDATE_CHECK=1` turns the check off. `fusen update` still works.

The running server asks GitHub every 8 hours, three times a day. It keeps the answer in
`~/.fusen/update.json` (`checkedAt`, `latest`) and looks at that when it starts and every hour, so
neither a restart nor a laptop that slept moves the checks closer together or further apart. A
failed check is logged and otherwise ignored.

## What the owner sees

When a newer release exists, the owner's page (never a guest's) offers the update, and
`fusen doctor` lists it. Every other command ends with a line on stderr that says so and tells an agent
to ask its user first. `Run` in `internal/cli/cli.go` prints it for all of them, from `update.json`, so
no command waits for the network. The hooks and `fusen serve` stay silent, because an agent or a log
takes what they print.

Updating from the page starts `fusen update --yes` in the background. An update that works stops the
server on its way, so if that command ends while the server still runs and has not said why, the
server marks the update failed: the page says so and the owner can try again.

## `fusen update`

The running (old) binary leads. The new binary does the steps forward, because only it has the
new Worker and the new migrations. The old binary undoes them if anything fails, because only it
has the old Worker.

1. Look up the latest release. If it is not newer, say so and stop.
2. Show what will change and ask (skipped with `--yes`): the binary, the agent integrations, the
   Worker (if Cloudflare is connected), and a restart.
3. Download `checksums.txt` and `checksums.txt.sig` and check the signature. Download the
   archive for this OS and architecture, check its sha256 against `checksums.txt`, extract `fusen`
   into a temporary folder next to the executable, and check that `fusen --version` prints the new
   version.
4. Keep the old ones: copy the executable to `<executable>.prev`, and link every file of `pages/` into
   `pages.prev/` (a hard link costs no space, and it is a true snapshot because a `page.json` is only
   ever replaced by a rename and a version file is never edited).
5. Put the new binary in place with one rename over the executable.
6. Run `<executable> update --finish` (the new binary). It:
   1. stops the running server and waits until its process is gone, because a server that has
      only stopped answering may still be saving its data;
   2. opens the store, which migrates the local data;
   3. redeploys the same Worker (same name, account and secret: never a second Worker) if
      Cloudflare is connected, and waits until it reports the new version;
   4. starts the server, which brings the agent integrations up to date and pushes fresh page
      shells to the Worker;
   5. checks that the server reports the new version.
7. If the finish step fails, the old binary puts back `<executable>.prev`, stops the new server if
   it runs (it saves its data until it is down), puts back `pages.prev/` as `pages/`, redeploys its
   own Worker, starts its own server, and says which step failed.
8. On success, delete the `.prev` files and `pages.prev/`.

## Migrations

Both stores carry a format number and a list of ordered steps. Opening a store runs the steps
above its number, in one go, then records the new number. A store already current runs nothing.

- **Local** (`~/.fusen/pages/<page-id>/page.json`, one file per page): field `format`. A file with
  a newer format than this binary knows is refused with a message to update fusen, because saving
  it would drop fields this binary doesn't know. A file that cannot be read is set aside as
  `page.json.broken-<time>` and that page is skipped; the other pages load.
- **Worker** (the Durable Object's SQLite): the `schema` row of the `numbers` table. Steps run
  inside one transaction when the object starts. Step 1 is the schema as it was before versioning,
  written with `IF NOT EXISTS`, so Workers deployed before versioning pick up the number without
  changes.

Rules for every step:

- A Worker step only adds: it never removes or renames what the previous release reads. A
  rollback puts the old Worker code back but leaves the tables as the new code made them. A local
  step may reshape anything, because a rollback puts the old data back.
- Each step has a test that feeds in data in the old shape and checks the new shape.

## Page shells on the Worker

Each shared page stores the shell HTML that the local fusen rendered when it published the page.
After an update the local server pushes a fresh shell for every live shared page whose shell was
rendered by another version, so shared pages run the new overlay in full.

## Open tabs

Every live connection (the local server's and the Worker's) starts with a message that carries
the server's version. A tab remembers the first version it hears. When a later connection reports
another version, the tab shows "fusen was updated · Reload", for owners and guests alike. Until then
the owner's tabs show "fusen is updating…": whoever stops fusen to start another version says so
(`fusen update`, a newer fusen taking over, `fusen stop --updating`), and fusen closes each tab's
connection with a code that says why. A tab that waited about five minutes in vain says that fusen
isn't running. Guests are not told that the owner's fusen is away. Nothing reloads by itself, so a
half-written comment is never lost. A Worker code update doesn't always hang up on open tabs, so the
Worker also tells tabs that joined under an older version which version runs now, the first time it
starts after an update.

## Testing

- Unit tests for each part: release lookup, signature, checksum and archive handling, version
  comparison, each migration step, the update and rollback steps, the page's update states.
- End to end, by hand, with nothing shared with the real fusen:
  1. Make a throwaway key pair (`go run ./cmd/release-sign keygen`) and export it as
     `FUSEN_RELEASE_PUBLIC_KEY` and `FUSEN_RELEASE_SIGNING_KEY`.
     Build releases with `make release VERSION=v0.0.1` (and v0.0.2, ...). For a failed update,
     build one from a copy of the source whose `serve` returns an error.
  2. Serve them with `node scripts/release-server.mjs 4793 <folder>`: every `vX.Y.Z` folder in it
     is a release and the highest is the latest, so copying a folder in publishes it.
  3. Run fusen with its own `FUSEN_HOME`, its own ports, `FUSEN_UPDATE_URL=http://127.0.0.1:4793`,
     and a throwaway Worker (`fusen connect cloudflare --name <throwaway>`), never your own.
  4. Update from the page and with `fusen update`, with the owner's page and guest tabs (the
     Worker link and the wifi link) open. Check pages, comments and share links before and after,
     the reload prompt in every tab, the server and the Worker reporting the new version, one
     Worker with a new deployment, and a failed update putting the program, the local data, the
     Worker and the server back as they were.
