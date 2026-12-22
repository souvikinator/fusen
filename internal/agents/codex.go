package agents

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"slices"
	"time"

	"github.com/souvikinator/fusen/internal/agents/codexapp"
	"github.com/souvikinator/fusen/internal/pause"
	"github.com/souvikinator/fusen/internal/update"
)

const (
	busyGrace = 10 * time.Second
	busyCheck = 200 * time.Millisecond
)

// codexWaker reaches Codex sessions through Codex's app-server daemon, which runs their turns.
type codexWaker struct {
	home      string
	version   string
	busyGrace time.Duration
}

// codexHealth says whether the app-server daemon can wake terminal sessions and, by asking the daemon, whether Codex
// runs fusen's hooks: it runs none that nobody has trusted.
func codexHealth(ctx context.Context, in *InstallContext) []Health {
	w := codexWaker{home: codexDir(in), version: in.Version}
	daemon := w.daemonHealth(ctx)
	if !daemon.OK {
		return []Health{daemon}
	}
	return append([]Health{daemon}, w.hookHealth(ctx)...)
}

func (w codexWaker) daemonHealth(ctx context.Context) Health {
	cmd := exec.CommandContext(ctx, "codex", "app-server", "daemon", "version")
	cmd.Env = append(os.Environ(), "CODEX_HOME="+w.home)
	output, err := cmd.Output()
	if errors.Is(err, exec.ErrNotFound) {
		return Health{false, "codex isn't on PATH, so fusen can't check its app-server daemon", ""}
	}
	var daemon struct {
		Status           string `json:"status"`
		CLIVersion       string `json:"cliVersion"`
		AppServerVersion string `json:"appServerVersion"`
	}
	if err == nil {
		err = json.Unmarshal(output, &daemon)
	}
	switch {
	case err != nil || daemon.Status != "running":
		return Health{
			false, "the app-server daemon isn't running, so comments can't start a turn; they wait for your next prompt",
			"Codex starts it with a new session; or run: codex app-server daemon start",
		}
	case update.IsNewer("v"+daemon.CLIVersion, "v"+daemon.AppServerVersion):
		return Health{
			false, fmt.Sprintf("the app-server daemon runs %s, older than the codex CLI (%s)", daemon.AppServerVersion, daemon.CLIVersion),
			"update it with /daemon in Codex, or when no turn is running: codex app-server daemon update",
		}
	default:
		return Health{true, "the app-server daemon is running (" + daemon.AppServerVersion + "): comments start a turn in idle sessions", ""}
	}
}

// hookHealth says whether Codex will run fusen's hooks. It says nothing when Codex knows of none.
func (w codexWaker) hookHealth(ctx context.Context) []Health {
	var hooks []codexapp.Hook
	err := w.with(ctx, func(conn *codexapp.Conn) (err error) {
		hooks, err = conn.Hooks()
		return err
	})
	if err != nil {
		return []Health{{false, "couldn't ask whether fusen's hooks are trusted: " + err.Error(), ""}}
	}
	hooks = slices.DeleteFunc(hooks, func(hook codexapp.Hook) bool { return !runsFusenHook(hook.Command) })
	switch {
	case len(hooks) == 0:
		return nil
	case slices.ContainsFunc(hooks, func(hook codexapp.Hook) bool { return !hook.Trusted() }):
		return []Health{{
			false, "fusen's hooks aren't trusted yet, so Codex doesn't run them",
			"trust them with /hooks in Codex",
		}}
	case slices.ContainsFunc(hooks, func(hook codexapp.Hook) bool { return !hook.Enabled }):
		return []Health{{
			false, "fusen's hooks are switched off",
			"switch them on with /hooks in Codex",
		}}
	default:
		return []Health{{true, "fusen's hooks are trusted", ""}}
	}
}

func (w codexWaker) Reaches(ctx context.Context, session string) error {
	return w.with(ctx, func(conn *codexapp.Conn) error {
		state, err := conn.State(session)
		if err != nil {
			return err
		}
		if sessionState(state) == SessionClosed {
			return fmt.Errorf("codex app-server: %w", ErrSessionClosed)
		}
		return nil
	})
}

func (w codexWaker) Wake(ctx context.Context, session, text string) error {
	return w.with(ctx, func(conn *codexapp.Conn) error {
		giveUp := time.Now().Add(w.busyGrace)
		for {
			state, err := conn.State(session)
			switch {
			case err != nil:
				return err
			case sessionState(state) == SessionIdle:
				return conn.StartTurn(session, text)
			case sessionState(state) == SessionClosed:
				return fmt.Errorf("codex app-server says %q: %w", state, ErrSessionClosed)
			case time.Now().After(giveUp):
				return ErrSessionBusy
			}
			if !pause.For(ctx, busyCheck) {
				return fmt.Errorf("wake codex: %w", ctx.Err())
			}
		}
	})
}

func (w codexWaker) Watch(ctx context.Context, session string, seen func(SessionState) bool) error {
	return w.with(ctx, func(conn *codexapp.Conn) error {
		return conn.Watch(session, func(state string) bool { return seen(sessionState(state)) })
	})
}

// sessionState reads a daemon thread state. A turn that failed leaves its thread in systemError,
// which takes new turns like idle.
func sessionState(state string) SessionState {
	switch state {
	case codexapp.Active:
		return SessionRunning
	case codexapp.NotLoaded:
		return SessionClosed
	default:
		return SessionIdle
	}
}

func (w codexWaker) with(ctx context.Context, do func(conn *codexapp.Conn) error) (err error) {
	conn, err := codexapp.Dial(ctx, codexapp.Socket(w.home), w.version)
	if err != nil {
		return err
	}
	defer func() {
		err = errors.Join(err, conn.Close())
		if err != nil && ctx.Err() != nil {
			err = fmt.Errorf("%w: %w", ctx.Err(), err) // ending ctx hangs up, which breaks the call
		}
	}()
	return do(conn)
}
