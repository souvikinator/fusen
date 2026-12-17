# Agent drivers

Everything fusen knows about one coding agent lives here. The rest of fusen (server, store,
overlay, CLI) never special-cases an agent: it only talks to the drivers through the `Driver`
contract in [`agents.go`](./agents.go).

```
internal/agents/
  agents.go         the contract (Driver), the registry, and reading the session from the env
  drivers.go        the five drivers: Claude Code, Codex, OpenCode, Pi, oh-my-pi
  hooks.go          shared by agents with hooks.json-style command hooks (Claude Code, Codex)
  wake.go           Waker: starting a turn from outside; Codex's, through codexapp
  codexapp/         a client for Codex's app-server daemon socket, and a fake one for tests
  changes.go        ChangeSet: the only way a driver writes files (dry runs, backups, idempotent),
                    and how `fusen doctor` knows whether an agent is installed
  jsonobject.go     a JSON object that keeps its key order, so settings files keep their layout
  opencode/plugin.js  runs inside OpenCode (copied in by install, with the binary and agent filled in)
  pi/extension.ts     runs inside Pi and oh-my-pi (copied in the same way)
  skill/SKILL.md      what an agent should know; the skill, or the AGENTS.md block
```

The plugin, extension and skill are compiled into the binary, so installing needs nothing else.

## What a driver provides

| Field                    | Meaning                                                                                                                                                                            |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Name`                   | What `fusen install <name>` takes, and what listeners report as `agent`.                                                                                                           |
| `Label`                  | The agent's display name.                                                                                                                                                          |
| `Delivery`               | How the agent takes comments when a turn ends; see below. `fusen hook stop` hands them over that way.                                                                              |
| `SessionVariables`       | Environment variables the agent sets for the commands it runs that carry its session id. Only list one if it equals the id the agent's hooks or plugin report.                     |
| `install`                | Wires fusen into the agent's config, writing only through `ctx.Changes`, so dry runs, backups and idempotency work. Returns a short note, e.g. "Restart ...".                      |
| `WakeVia` (with `waker`) | How fusen wakes the agent, in words: `fusen install` prints it ("through Codex's app-server daemon"), so the CLI names no agent.                                                   |
| `waker` (optional)       | For an agent whose sessions fusen can start a turn in from outside (Codex, through its app-server daemon). Its Stop hook then ends the turn and leaves `fusen hook relay` to wait. |

## How comments reach a session

Every agent runs one command, `fusen hook stop --agent <name>`, when a turn ends: from a hook
(Claude Code, Codex) or from the plugin (OpenCode, Pi, oh-my-pi). It talks to fusen's endpoints
with `{ session, cwd }`, and the driver's `Delivery` says how it hands the comments over:

| Delivery            | Agents                    | What `hook stop` does                                                                                                                                                                                                |
| ------------------- | ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DeliverByExitCode` | Claude Code               | Waits in the background, prints the comments to stderr and exits 2, which wakes the agent.                                                                                                                           |
| `DeliverByWaker`    | Codex (and unknown names) | Ends the turn and starts `fusen hook relay` when the driver has a waker that reaches the session; the relay waits, then starts a turn through the waker. Otherwise holds the turn, printing a "keep going" decision. |
| `DeliverByPlugin`   | OpenCode, Pi, oh-my-pi    | Waits, then prints one line, `{"text":"..."}`, and keeps running. The plugin posts the text and answers with one line: `ok` confirms the comments, anything else (or closing stdin) releases them. Then it exits.    |

The endpoints behind it:

- `GET /api/wait`: long-poll. Resolves with `{ status: 'comments', text }` when the user sends
  comments, `idle` when nothing is under review, `superseded` when a newer listener for the same
  session took over, or `timeout`. One listener per session; the newest wins. Also pass
  `agent=<driver name>` and `mode=wake|hold`: the page uses them to show the user which agent is
  connected and whether it can hear them, and shows **Finish** only for a `hold` agent that is waiting.
- `GET /api/pending`: the same, without waiting.

The page treats a session as **listening** while a listener is attached, **working** right after
comments were handed over (or, for a `hold` agent, when it left mid-review), and **not connected**
otherwise, in which case Send is disabled. So a plugin should stay connected for the whole
session, running `hook stop` again after each hand-over, as the Pi extension and OpenCode plugin
do. The command itself keeps retrying if fusen goes away mid-wait (a restart, an upgrade), but
only if it was up when the command started. That way every session that's still open reconnects
on its own after a restart, and a closed session (whose plugin is gone with it) doesn't.

Unlike other hooks, which never fail the agent, `hook stop` for a plugin exits non-zero with the
reason on stderr when fusen refuses it, so the plugin can tell the user. Nothing to do, or fusen
not running, is exit 0 with no output: the plugin stops listening.

The other hook commands are `fusen hook relay`, which Codex's Stop hook starts, and `fusen hook
prompt`, which attaches waiting comments to the user's next message. A plugin file starts with two
placeholders for the binary and the agent's name; `install` fills them in, so the plugin runs the
binary that installed it.

## Adding an agent

1. Find the agent's entry point that can either **start a turn from outside** (best) or **hold
   the end of a turn**, and how it identifies its session.
2. Pick a delivery: `DeliverByExitCode` if its background hook wakes it by exit code,
   `DeliverByPlugin` if a plugin of its own starts the turn, `DeliverByWaker` if fusen can start
   a turn from outside (give the driver a `waker`) or the Stop hook holds the turn.
3. Add a `Driver` to [`drivers.go`](./drivers.go). Put code that runs inside the agent (a plugin,
   an extension) in a folder here, embed it, and copy it in from `install` with
   `installPlugin`, which fills in the binary and agent name.
4. Add it to `Drivers` in [`agents.go`](./agents.go).
5. Test it: check `install` writes the right config in `agents_test.go`, and drive its plugin
   with a fake host against the real binary in `test/plugins.test.js`.
6. Run `make check`.
