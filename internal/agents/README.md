# Agent drivers

Everything fusen knows about one coding agent lives here. The rest of fusen (server, store,
overlay, CLI) never special-cases an agent: it only talks to the drivers through the `Driver`
contract in [`agents.go`](./agents.go).

```
internal/agents/
  agents.go         the contract (Driver), the registry, and reading the session from the env
  drivers.go        the six drivers: Claude Code, Codex, OpenCode, Pi, oh-my-pi, Hermes
  hooks.go          shared by agents with hooks.json-style command hooks (Claude Code, Codex)
  wake.go           Waker: the contract for reaching a session from outside (wake it, watch it)
  claude.go         what `fusen doctor` checks about the Claude desktop app
  codex.go          Codex's Waker, through its app-server daemon, and its app's Queue
  codexapp/         a client for Codex's app-server daemon socket, and a fake one for tests
  hermes.go         switches fusen's plugin on in Hermes' config.yaml
  changes.go        ChangeSet: the only way a driver writes files (dry runs, backups, idempotent),
                    and how `fusen doctor` knows whether an agent is installed
  jsonobject.go     a JSON object that keeps its key order, so settings files keep their layout
  shellwords.go     splits a hook's command into words, to recognise fusen's own hooks
  yamllines.go      adds lines to a YAML file and leaves the rest of it byte for byte alone
  opencode/plugin.js  runs inside OpenCode 1 and 2 (copied in by install, with the binary and agent filled in)
  pi/extension.ts     runs inside Pi and oh-my-pi (copied in the same way)
  hermes/plugin.py    runs inside Hermes (copied in the same way, next to its plugin.yaml)
```

What an agent should know is one file, `plugins/fusen/skills/fusen/SKILL.md`. Install writes it as a skill in each
agent's own folder, never in AGENTS.md. Codex shows its model only the names of skills, so there the name says when to
use it. Codex also reads `~/.agents/skills`, but so do OpenCode, Pi and oh-my-pi, which would then have the skill twice.

The file lives in the plugin that Claude's and Codex's plugin lists and skills.sh hand out, which carries no hooks: only
`fusen install` adds those, so an agent with both never runs them twice. The version in its `plugin.json` is
raised before each release. `make plugin-packages` makes the copies for Hermes' catalog (`plugins/hermes`) and for Pi
(npm) from it.

The plugins, extension and skill are compiled into the binary, so installing needs nothing else.

## What a driver provides

| Field                       | Meaning                                                                                                                                                                |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Name`                      | What `fusen install <name>` takes, and what listeners report as `agent`.                                                                                               |
| `Label`                     | The agent's display name.                                                                                                                                              |
| `Delivery`                  | How the agent takes comments; see below. `fusen hook listen` hands them over that way.                                                                                 |
| `SessionVariables`          | Variables only this agent sets for the commands it runs, so they name the session and the agent. Only list one if it equals the id the agent's hooks or plugin report. |
| `install`                   | Wires fusen into the agent's config, writing only through `ctx.Changes`, so dry runs, backups and idempotency work. Returns a short note, e.g. "Restart ...".          |
| `WakeVia` (with `waker`)    | How fusen wakes the agent, in words: `fusen install` prints it ("through Codex's app-server daemon"), so the CLI names no agent.                                       |
| `waker` (optional)          | For an agent whose sessions fusen can start a turn in from outside (Codex, through its app-server daemon). `background-listen` then follows and wakes it.              |
| `queue` (optional)          | For sessions fusen can't watch or wake, only queue messages for (the Codex app's); see [The desktop apps](#the-desktop-apps).                                          |
| `health` (optional)         | What `fusen doctor` says about an installed agent: whether it can be woken, whether it runs fusen's hooks, whether it is new enough.                                   |
| `UnattendedWhen` (optional) | Tells from a hook's environment that nobody attends the session, so no listener starts and no turn is marked.                                                          |

## How comments reach a session

One listener per turn, one signal. It is the same on all six agents.

```
turn starts ──────────────► fusen hook listen      starts fusen if it is off, marks the turn started, then waits
turn ends / Esc / error ──► fusen hook turn-ended  the server marks the turn over, then either
                                                    - hands waiting comments to the listener, or
                                                    - lets the listener go ("idle") if the session owns no page
comment while listening ──► the listener wakes the agent ──► a new turn ──► a new listener (replaces any older one)
agent goes on with another session, or its process is gone ──► the page says "isn't connected"
```

A **listener** is a process that waits for comments and hands them to the agent. It starts when a
turn starts and lives through the turn. Nothing starts a listener when a turn ends. The newest
listener for a session replaces the older one.

The commands under `fusen hook`:

| Command             | Who runs it                                                | Job                                                                                                             |
| ------------------- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `listen`            | every agent, when a turn starts                            | Starts fusen if it is off, marks the turn started, then waits for comments and hands them over the agent's way. |
| `resumed`           | Claude Code, when a session is opened again                | Listens like `listen`, but marks no turn, as none runs.                                                         |
| `turn-ended`        | every agent, when a turn ends (cleanly, by Esc, or failed) | Tells the server the turn ended.                                                                                |
| `session-ended`     | Claude Code, on `/clear` and `/resume`                     | Tells the server the agent left the session, so its listener is let go.                                         |
| `pending-comments`  | Claude Code and Codex, when a typed prompt starts a turn   | Attaches comments that already wait to that prompt. Nothing else.                                               |
| `background-listen` | fusen itself, for Codex; never written into a config       | Codex's listener process. Hidden from `--help`.                                                                 |
| `start-fusen`       | fusen itself, for a listener; never written into a config  | Starts fusen if it is off, then ends. Hidden from `--help`.                                                     |

The driver's `Delivery` says how `listen` hands comments over:

| Delivery            | Agents                         | What `hook listen` does                                                                                                                                                                                                         |
| ------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DeliverByExitCode` | Claude Code                    | Marks the turn started, waits in the background, prints the comments to stderr and exits 2, which wakes the agent. Prints nothing on stdout.                                                                                    |
| `DeliverByPlugin`   | OpenCode, Pi, oh-my-pi, Hermes | Marks the turn started, prints `{"listening":true}`, waits, then prints `{"text":"..."}`. The plugin posts the text and answers on stdin: `ok` confirms, anything else (or closing stdin) releases the comments. Then it exits. |
| `DeliverByWaker`    | Codex (and unknown names)      | Marks nothing. Starts `fusen hook background-listen` detached and returns. An agent with no waker, or an empty session, gets a usage error.                                                                                     |

A run nobody attends does not listen, and marks no turn: its agent may wait for the hook to exit
(`claude -p` does). A driver says how to tell from the hook's environment (`UnattendedWhen`); only
Claude Code can (`CLAUDE_CODE_SESSION_ATTENDED=0`). OpenCode, Pi, oh-my-pi and Hermes need none: their
plugin's listener ends with the agent process.

### The server's rules

`GET /api/wait` is the listener's long poll. It answers `comments`, `idle` (nothing is under
review), `superseded` (a newer listener took over, or the agent left the session), `taken` (another
live agent process listens for the session) or `timeout`. The server follows three rules:

1. Attaching a listener never ends a turn.
2. Comments go to a listener only while its agent process (`owner`) is not in a turn.
3. While the listener's agent process is in a turn, the listener gets no answer at all, not even
   `idle`: the agent may still open a page, and a page opened mid-turn shows the agent as working.

So when the turn is over: waiting comments are handed over; with none and no page owned by the session
the listener gets `idle` and exits; with none and a page it owns it keeps waiting.

`GET /api/pending` is the same check without waiting and without the turn rule. `pending-comments`
uses it to attach waiting comments to the prompt that starts a turn.

The listener's wait reconnects in rounds, so `listen` itself marks the turn started, once, before
its first wait: the server can't do it when a listener attaches. The command keeps retrying if
fusen goes away mid-wait (a restart, an upgrade). That way every open session reconnects on its own
after a restart, and a closed one doesn't.

Only `listen` starts fusen, and only one that is off: another version that runs is left alone, or two
versions in use would keep restarting each other. It has to be on before the agent opens its first
page, as nothing listens again before the next turn. The listener does not start it as its own child
but through `start-fusen`, which ends at once. A child that stopped would keep its pid until the
listener ends, hours later, so `fusen stop` would wait for it in vain; and an agent that ends its hooks
with all their children would take fusen down.

Unlike other hooks, which never fail the agent, `listen` and `turn-ended` for a plugin agent exit
non-zero with the reason on stderr when fusen refuses them, so the plugin can tell the user. Nothing
to do, or a fusen that can't start, is exit 0.

The page treats a session as **working** while a turn runs, **listening** while a listener is
attached and no turn runs, and **not connected** otherwise. The page then keeps what you ask until an
agent listens.

### Which session owns a page

A page belongs to the session that ran `fusen open` for it. A listener gets only its own session's
pages, and a request without a session is refused (400). There is no lookup by folder. A page opened
with no session is handed to nobody, and `fusen open` says so.

`fusen open` reads the session from its environment (`FromEnvironment`):

| Agent        | Where the session id comes from                                                          |
| ------------ | ---------------------------------------------------------------------------------------- |
| Claude Code  | `CLAUDE_CODE_SESSION_ID`, set on every shell command                                     |
| Codex        | `CODEX_SESSION_ID`, set on every shell command                                           |
| Pi, oh-my-pi | `PI_SESSION_ID`, set by the agent itself (Pi 0.82, oh-my-pi 18.19 or newer)              |
| OpenCode 1   | The plugin's `shell.env` hook sets `FUSEN_SESSION` for every shell command in a session  |
| OpenCode 2   | `OPENCODE_SESSION_ID`, set on every shell command (2.0.19 or newer)                      |
| Hermes       | `HERMES_SESSION_ID`, set on every shell command (0.21.6 or newer; see [Hermes](#hermes)) |

`FUSEN_SESSION` also works by hand and wins over the others. `PI_SESSION_ID` and `FUSEN_SESSION` name
a session but not the agent, so they are not in a driver's `SessionVariables`; the listener reports
the agent name. The oldest versions of OpenCode are in [`agents.toml`](../../site/data/agents.toml).

## How the page knows a turn runs

Every agent sends the same two signals; only who sends them differs. fusen keeps them per agent
process (`--owner`), so two windows on one session don't mix up their turns.

| Signal                     | Claude Code                                      | Codex                                             | OpenCode, Pi, oh-my-pi, Hermes                                                   |
| -------------------------- | ------------------------------------------------ | ------------------------------------------------- | -------------------------------------------------------------------------------- |
| A turn started             | `hook listen` (also for turns a hook woke)       | `background-listen`, from the daemon's state      | `hook listen`, spawned by the plugin                                             |
| It ended                   | `hook turn-ended` (Stop, StopFailure, Interrupt) | `hook turn-ended` (Stop), and `background-listen` | `hook turn-ended`, run by the plugin                                             |
| It was cut short or failed | `hook turn-ended` (Interrupt, StopFailure)       | `background-listen` (Codex runs no hook for it)   | `hook turn-ended`, run by the plugin                                             |
| The agent quit             | the listener dies with it                        | `background-listen` sees the session close        | the listener dies with it                                                        |
| It went on to another chat | `hook session-ended` (SessionEnd)                | nothing: the daemon keeps the session open        | the plugin ends the listener, unless the agent keeps the session open (OpenCode) |

Claude Code's UserPromptSubmit runs `pending-comments`, which answers at once, and `listen`, which
keeps waiting in the background; a background hook survives Esc. Its Interrupt hook can't run
background work, which is fine: it only signals `turn-ended`.

The plugins start `listen` when a turn starts (OpenCode 1: the first `busy` status since the last
idle; OpenCode 2: `session.execution.started`; Pi and oh-my-pi: `agent_start`; Hermes: `pre_llm_call`).
They run `turn-ended` when it ends (OpenCode 1 `session.idle`; OpenCode 2 `session.execution.succeeded`,
`failed` or `interrupted`; Pi and oh-my-pi `agent_end` and `agent_settled`; Hermes `on_session_end`,
which despite its name follows every turn). A plugin tells fusen about a session's turns
strictly in the order they happened: `turn-ended` runs only after that turn's listener printed
`{"listening":true}` or closed, and the next turn's listener starts only after that `turn-ended`
finished. So an end never reaches fusen before its start, nor after the next start. A plugin never
kills a listener because a newer turn started: the server replaces it, or it is finishing a
hand-over, and killing it would deliver the comments twice. Listeners are killed only when the
session is deleted, the agent goes on with another chat, or it shuts down.

Claude Code doesn't wait for its background hook, so there an end can reach fusen before its start,
above all when `listen` has fusen to start first. Both hooks name the turn (`prompt_id`), and the server
takes a turn that has already ended for over when its start comes in.

### OpenCode's two versions

[`opencode/plugin.js`](./opencode/plugin.js) is one file for both. Its `Sessions` class does the work and knows nothing
of versions; OpenCode 1 calls `server()` and OpenCode 2 calls `setup()`, which only turn that version's events and way of
prompting into it. Later OpenCode 1 calls `setup()` too, with a context that has no sessions, so it does nothing there.

OpenCode 2 runs the plugin in a background service, once for every folder it has open, and each instance hears the events
of all sessions. So the instance of a session's folder takes its turn. The service keeps the plugin's code until it is
restarted, and its turns and listeners go on after the window is closed.

A command OpenCode 2 runs gets `OPENCODE_SESSION_ID`. The service's own environment comes from wherever it was first
started, which may be inside another agent, so the plugin takes the variables that name another agent's session out of
every command. Install fills their names in from the drivers.

### The desktop apps

**Claude's** Code tab runs a Claude Code of its own, which reads the same hooks, so the driver works
there as in the terminal. The app shuts idle sessions down, listener and all, and starts them again
later, so `SessionStart` (matcher `resume`) runs `fusen hook resumed`. It listens without marking a
turn: `listen` there would leave the page working, and hold comments for the end of a turn that never
started. Before Claude Code 2.1.335 there is no `Interrupt` hook, and `fusen doctor` says when the
app's copy is that old.

**Codex's** app runs its sessions in an app-server of its own that nothing else can connect to. The
driver spots it by `CODEX_INTERNAL_ORIGINATOR_OVERRIDE=Codex Desktop`, which the app sets and hooks
inherit, and gives such a session a `Queue` in place of the daemon:

- `background-listen` adds comments with `codex queue`, run from the app-server's own program (the
  process that runs the hooks). Every Codex server starts a turn with a queued message once its
  thread is idle.
- fusen hears of none of these turns. It tells the server the hand-over is `queued`, which then
  starts no turn and follows no ask, so none is marked unanswered. The listener keeps listening.
- `turn-ended` also starts a listener, because the one from the turn's start left if no page was open
  yet.
- After an interrupted turn (Stop, or the app quitting mid-turn), Codex keeps queued messages until
  another turn completes.
- Codex runs no hook nobody trusted. `fusen doctor` asks the daemon (`hooks/list`) about that.

### Codex

A terminal session's turns run in Codex's app-server daemon, which fusen can see and wake from
outside, and Codex runs no hook when a turn is cut short or fails. So `listen` only starts
`background-listen`, one process that does both jobs through the driver's `Waker.Watch`. The daemon
pushes every thread's state to every client.

`background-listen` leaves quietly, marking nothing, if the daemon can't reach the session
(started outside it, or `codex exec`): nobody listens, and the page says so. Otherwise it
reports `turn-started` when the state becomes running and `turn-ended` when it stops being running,
including when the session closes mid-turn. If the first state is not running it reports nothing. It
starts waiting for comments only after the first state is handled, so the server knows of a running
turn before the listener can be handed anything. Comments arrive, it wakes the session through the
daemon, and it ends. If the wake finds the session busy (the turn began a moment before the watch
said so), it settles the comments as not delivered and waits again, so the turn's end hands them over.
It also ends when the server says idle, superseded or taken, when the session closes, when its
agent process is gone, or on an error: a failed report or a lost watch ends it with that error. The
woken turn runs `listen` again, which starts the next listener.

### Hermes

A Hermes plugin runs only if `config.yaml` names it under `plugins.enabled`, and may only start turns
with `plugins.entries.fusen-bridge.allow_gateway_injection`. `install` adds both, unless somebody switched
the plugin off (`hermes plugins disable fusen-bridge`, or the permission set to `false`): then it says so
and changes nothing.

Where a chat runs decides what the plugin has to do:

| Chat                                         | Runs in                                | Session key                                |
| -------------------------------------------- | -------------------------------------- | ------------------------------------------ |
| Terminal chat, before Hermes 0.22.3          | its own process                        | none: a message goes to the process's chat |
| TUI and desktop app; every chat since 0.22.3 | a process that several chats can share | one per chat: a message names its chat     |

- A message put into a terminal chat with no key **cuts the running turn short**, so the plugin always
  waits for the turn's end.
- In a process with no key, every agent that starts, such as the self-review Hermes runs after some
  turns, replaces the `HERMES_SESSION_ID` its commands see. The plugin sets the chat's own id again at
  each turn's start, so `fusen open` names the right session.
- Before Hermes 1.0.5 a turn that ends because the model's API failed runs no hook at all. The page
  says the agent is working until the next turn starts.

## When an ask counts as unanswered

An ask the agent got and then stopped on (Esc, a model error, a kill) is marked `unansweredAt`, and
the page says `No answer` with an Ask again button. The mark goes on only when the turn that
**received** the ask has ended, or its agent process went away, with no agent reply in the thread
since the ask was sent. `internal/sessions/asks.go` follows each hand-over in memory for that:

1. The hand-over names the asks, the session and the agent process (`owner`).
2. The turn that gets them is the one running when a typed prompt takes them (`pending-comments`),
   otherwise the owner's next `turn-started`. A `turn-ended` before that belongs to the turn before
   (Pi reports a turn's end twice; Codex has the `Stop` hook and the daemon watch) and marks nothing.
3. The `confirm` can come before the turn starts (Claude Code, Codex) or after it, even after it
   ended (a plugin whose post resolves with the turn): the mark waits for both the confirm and the
   end.
4. A turn that hasn't ended after two hours is given up on: the page stops saying the agent works, and
   what the turn got is marked too.
5. A `release` forgets the hand-over, and an agent reply clears the mark, even a late one.

The order of events per agent:

| Agent                          | Order                                                                                                             |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| Claude Code                    | turn ends, hand-over, confirm (before the hook exits 2), woken turn starts, reply, turn ends                      |
| Codex                          | turn ends, hand-over, wake, confirm and the daemon's `turn-started` in either order, reply, turn ends             |
| OpenCode, Pi, oh-my-pi, Hermes | turn ends, hand-over, the plugin posts, the turn starts and the confirm follows in either order, reply, turn ends |

A restart of fusen forgets the turns and the hand-overs, so an ask delivered before it stays
delivered and is never marked. The agent process exiting marks its confirmed asks too, except for
Codex, whose daemon finishes the turn and answers after its window is gone.

## Adding an agent

1. Find how the agent runs something when a turn **starts** and when it **ends** (hooks, or a
   plugin's events), how a waiting process can **start a turn** in it, and how it identifies its
   session.
2. Pick a delivery: `DeliverByExitCode` if its background hook wakes it by exit code,
   `DeliverByPlugin` if a plugin of its own starts the turn, `DeliverByWaker` if fusen can start
   a turn from outside (give the driver a `waker`).
3. Add a `Driver` to [`drivers.go`](./drivers.go). Put code that runs inside the agent (a plugin,
   an extension) in a folder here, embed it, and copy it in from `install` with
   `installPlugin`, which fills in the binary and agent name.
4. Add it to `Drivers` in [`agents.go`](./agents.go).
5. Test it: check `install` writes the right config in `agents_test.go`, and drive its plugin
   with a fake host against the real binary in `test/plugins.test.js` (`test/hermes-host.py` is
   the fake host of the one that isn't JavaScript).
6. Run `make check`.
