package agents

import (
	"context"
	"errors"
)

// Waker starts a turn in an agent's session from outside the agent, and sees how the session is doing.
type Waker interface {
	// Reaches returns nil if the session is open where the Waker can wake it.
	Reaches(ctx context.Context, session string) error
	// Wake starts a turn with text once the session is idle, or returns ErrSessionBusy.
	Wake(ctx context.Context, session, text string) error
	// Watch calls seen with the session's state now and after each change, until seen returns false
	// or the session closes, which seen gets last.
	Watch(ctx context.Context, session string, seen func(SessionState) (more bool)) error
	// Health says whether the Waker can wake sessions at all.
	Health(ctx context.Context) Health
}

// SessionState is how a session is doing, as a Waker sees it.
type SessionState int

const (
	// SessionIdle takes a new turn.
	SessionIdle SessionState = iota
	// SessionRunning is in a turn.
	SessionRunning
	// SessionClosed is gone: the agent quit.
	SessionClosed
)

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
