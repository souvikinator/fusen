package agents

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"time"

	"github.com/souvikinator/fusen/internal/agents/codexapp"
	"github.com/souvikinator/fusen/internal/pause"
	"github.com/souvikinator/fusen/internal/update"
)

// Waker starts a turn in an agent's session from outside the agent.
type Waker interface {
	// Reaches returns nil if the session is open where the Waker can wake it.
	Reaches(ctx context.Context, session string) error
	// Wake starts a turn with text once the session is idle, or returns ErrSessionBusy.
	Wake(ctx context.Context, session, text string) error
	// Health says whether the Waker can wake sessions at all.
	Health(ctx context.Context) Health
}

// Health is what fusen doctor reports about a Waker.
type Health struct {
	OK     bool
	What   string
	Advice string
}

// Errors for a session a Waker can't wake.
var (
	ErrSessionBusy   = errors.New("the session is in a turn")
	ErrSessionClosed = errors.New("the session isn't open")
)

const (
	busyGrace = 10 * time.Second
	busyCheck = 200 * time.Millisecond
)

type codexWaker struct {
	home      string
	version   string
	busyGrace time.Duration
}

func (w codexWaker) Health(ctx context.Context) Health {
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
			false, "the app-server daemon isn't running, so idle sessions hold each turn open instead",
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

func (w codexWaker) Reaches(ctx context.Context, session string) error {
	return w.with(ctx, func(conn *codexapp.Conn) error {
		state, err := conn.State(session)
		if err != nil {
			return err
		}
		if state == codexapp.NotLoaded {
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
			case state == codexapp.Idle:
				return conn.StartTurn(session, text)
			case state != codexapp.Active:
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

func (w codexWaker) with(ctx context.Context, do func(conn *codexapp.Conn) error) (err error) {
	conn, err := codexapp.Dial(ctx, codexapp.Socket(w.home), w.version)
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, conn.Close()) }()
	return do(conn)
}
