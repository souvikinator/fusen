# End-to-end tests

Real clicks in a real browser, against the fusen in `dist/`.

```sh
make e2e-agents                                                  # every agent, every case
npx playwright test -c e2e/playwright.config.js --project=web    # the page alone: needs only Chrome
npx playwright test -c e2e/playwright.config.js --project=claude-terminal -g "Ask again" --headed
```

Two tests run at a time. Each takes up to 1 GB of memory, so set `E2E_WORKERS` to what your computer can take:
`E2E_WORKERS=4 make e2e-agents`.

Each run updates `dist/e2e-status.html` as it goes, so open it to follow along: the grid of last results, with the
error, screenshot, video and chat of every failure. `FUSEN_BIN=path` tests another build, such as the released one, and
writes `dist/e2e-status-other-build.html` instead. Agents are found on your `PATH`, so put another version's folder first
on it to test that one.

- `cases/`: written once, run on every agent and mode. The agent program is real; the model is a fake one.
- `web/`: the page without an agent, and sharing it. A stand-in runs the hooks when the test says so. The Cloudflare tests
  run fusen's Worker on your machine with `wrangler dev`, which `npx` downloads the first time: no account is needed.
- `agents/`: what differs between agents. One file each, listed in `agents/index.js`.
- `lib/`: the sandbox, terminals, fake model and what you do on a page.
- `report/`: the status page.

## The desktop apps

No test opens an app's window or uses your login. An app only shows what an agent beside it does: a copy of its own
(Claude, Codex) or the installed one's background service (Hermes). That agent is what runs fusen's hooks. So these
tests start it as the app does and send it what the app's window would (`lib/claude-app.js`, `lib/codex-app.js`,
`lib/hermes-app.js`). The window itself is the one thing they can't check. Without the Claude or ChatGPT app, its cases
are skipped.

fusen can't follow the turns of the Codex app, only put asks in its queue, so `cases/queue.spec.js` is for that alone.

## Rules

- **Nothing touches your own setup.** Every test has its own home folder, ports and fusen. Start programs only with the
  sandbox's environment. `guard.js` fails the run if fusen's part of your own agents' files changed.
- **No sleeps.** Wait for what you expect (`expect.poll`, `toHaveText`), and use `world.hold()` for a command that has
  to run until the test has done something.
- **Test through the page and the terminal**, as a person would. Read fusen's record (`review.thread`) to check what
  they can't show. Never change fusen to make a test pass.
- **A case that fails because of fusen stays failing**, with a `bug` annotation that says what goes wrong.
- **A case an agent can't do is skipped** with `test.skip(condition, reason)`; the grid shows the reason. The condition
  is a field of the agent, never its name.

## How the agent knows what to do

The fake model does what the newest message says, so a test writes the agent's part into what it types or asks:

- `[[run COMMAND]]` runs it in the shell.
- `[[say TEXT]]` answers with it, in the comment's thread or in the chat.
- `[[chat TEXT]]` answers in the chat only, so the thread gets no reply.
- `[[fail REASON]]` fails the model call until the test ends that outage. Get one from `world.outage()`.

## Adding an agent

| Field                   | What it is                                                                                            |
| ----------------------- | ----------------------------------------------------------------------------------------------------- |
| `label`                 | The name fusen shows on the page, as in "Agent is listening (Claude Code)"                            |
| `column`                | The name in the grid, when one agent has several modes (default: `label`)                             |
| `program`               | Its command; `--version` gives the version the grid shows. None if its app isn't installed            |
| `oldest`                | The oldest version fusen supports, if there is one; an older one is skipped                           |
| `shell`                 | The name of its shell tool, as the model sees it                                                      |
| `shellCall`             | The tool call that runs a command: `{ name, arguments }`                                              |
| `sessionVariable`       | The variable that holds the session id in its shell                                                   |
| `skillCue`              | What its model sees of fusen's skill from the start, if not the skill's description                   |
| `skillsUnseen`          | Set if the fake model drops the message that lists its skills                                         |
| `setUp`                 | Writes the settings of an agent set up before, runs `fusen install`, returns the environment          |
| `command`               | How to start it, or with a session, how to open that chat again                                       |
| `chatsIn`               | How its chats are opened, only if not in a terminal; then the fields about screens and keys go        |
| `isReady`               | Whether this screen shows it at its prompt                                                            |
| `isWorking`             | Whether this screen shows it working                                                                  |
| `stopKey`               | The key that stops a turn                                                                             |
| `asksToStopAgain`       | Only if one press is not enough: whether the screen asks for the stop key again                       |
| `listensWhenReopened`   | Set if fusen listens as soon as a chat is opened again, not only from its first message               |
| `newChatClosesTheOld`   | Set if a new chat in the same window ends the old one, so its page isn't connected                    |
| `quitCommand`           | What you type to quit                                                                                 |
| `newChatCommand`        | What you type to start a new chat in the same window                                                  |
| `headless`              | Runs one prompt without a window, optionally in an earlier chat, and gives what it said; not for apps |
| `compactCommand`        | What you type to compact the chat                                                                     |
| `hasCompacted`          | Whether this screen shows that the chat was compacted                                                 |
| `turnsProcess`          | Only if another process than the agent's window runs the turns: its pid                               |
| `openChatRefusal`       | What `headless` fails with on a chat that a window has open, only for an agent that refuses that      |
| `oneWindowPerChat`      | Set if a chat can only be open in one window                                                          |
| `turnsSurviveClose`     | Set if turns go on after the window is closed, so the page stays connected and asks are answered      |
| `quitEndsTheChat`       | Only with `turnsSurviveClose`: set if the quit command ends the chat all the same                     |
| `stopsBeforeQuit`       | Set if the quit command can't be typed during a turn                                                  |
| `failedTurnsSince`      | The oldest version that runs a hook when a model call fails, if older ones are supported              |
| `commandOutsideService` | How to start it without its background service, if it has one and that is possible                    |
| `hidesPageTurns`        | Set if its window doesn't show a turn that came from the page                                         |
| `queuesAsks`            | Set if fusen can't follow its turns, only put asks in its own queue                                   |
| `isHeld`                | Only if a closed window can keep a chat for a moment: whether it still does                           |
| `pauseBeforeEnter`      | Milliseconds between the text and Enter, only if it takes a faster Enter for part of a paste          |
| `traits`                | Fields that depend on the installed version: gets the environment, returns them                       |
