// Package presence works out whether an agent session can hear the owner right now.
package presence

import (
	"sync"
	"time"
)

// State is what the page shows about a session.
type State string

// States.
const (
	Listening State = "listening"
	Working   State = "working"
	Offline   State = "offline"
)

// Mode is how an agent takes comments: woken from outside, or holding its turn open.
type Mode string

// Modes.
const (
	ModeWake Mode = "wake"
	ModeHold Mode = "hold"
)

// ParseMode reads a mode from a query string; anything but "hold" is "wake".
func ParseMode(text string) Mode {
	if text == string(ModeHold) {
		return ModeHold
	}
	return ModeWake
}

// Reason is why a listener stopped.
type Reason string

// Reasons.
const (
	ReasonComments Reason = "comments"
	ReasonTimeout  Reason = "timeout"
	ReasonIdle     Reason = "idle"
	ReasonGone     Reason = "gone"
)

const (
	roundGap     = 15 * time.Second
	workingGrace = 2 * time.Hour
)

// Status is a session's presence as the page shows it.
type Status struct {
	State State
	Mode  Mode
	Agent string
}

type entry struct {
	mode       Mode
	agent      string
	attached   bool
	reason     Reason
	detachedAt time.Time
	timer      timer
}

type timer interface{ Stop() bool }

// Tracker remembers every session's listener; it is safe for concurrent use.
type Tracker struct {
	onChange func(session string)
	now      func() time.Time
	after    func(wait time.Duration, do func()) timer

	mu       sync.Mutex
	sessions map[string]*entry
	closed   bool
}

// New returns a Tracker that calls onChange whenever a session's presence may have changed.
func New(onChange func(session string)) *Tracker {
	return &Tracker{
		onChange: onChange,
		now:      time.Now,
		after:    func(wait time.Duration, do func()) timer { return time.AfterFunc(wait, do) },
		sessions: map[string]*entry{},
	}
}

// Close stops every timer and starts no more.
func (t *Tracker) Close() {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.closed = true
	for _, e := range t.sessions {
		stopTimer(e)
	}
}

// Attach records that a listener for session started waiting.
func (t *Tracker) Attach(session string, mode Mode, agent string) {
	t.mu.Lock()
	previous := t.sessions[session]
	if previous != nil {
		stopTimer(previous)
		if agent == "" {
			agent = previous.agent
		}
	}
	t.sessions[session] = &entry{mode: mode, agent: agent, attached: true}
	t.mu.Unlock()
	t.onChange(session)
}

// Detach records that the session's listener stopped, and why.
func (t *Tracker) Detach(session string, reason Reason) {
	t.mu.Lock()
	current := t.sessions[session]
	if current == nil || !current.attached {
		t.mu.Unlock()
		return
	}
	current.attached = false
	current.reason = reason
	current.detachedAt = t.now()
	expiry := workingGrace
	if reason == ReasonTimeout {
		expiry = roundGap
	}
	t.arm(current, expiry, func() { t.ranOut(session, current) })
	t.mu.Unlock()
	t.onChange(session)
}

// TurnEnded records that the session's turn ended with nobody listening, so it is no longer working.
func (t *Tracker) TurnEnded(session string) {
	t.mu.Lock()
	current := t.sessions[session]
	if current == nil || current.attached {
		t.mu.Unlock()
		return
	}
	current.reason = ReasonIdle
	t.mu.Unlock()
	t.onChange(session)
}

func (t *Tracker) arm(e *entry, wait time.Duration, do func()) {
	stopTimer(e)
	if !t.closed {
		e.timer = t.after(wait, do)
	}
}

func (t *Tracker) ranOut(session string, gone *entry) {
	t.mu.Lock()
	stays := t.sessions[session] == gone
	if stays {
		t.arm(gone, workingGrace, func() { t.forget(session, gone) })
	}
	t.mu.Unlock()
	if stays {
		t.onChange(session)
	}
}

func (t *Tracker) forget(session string, gone *entry) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.sessions[session] == gone {
		delete(t.sessions, session)
	}
}

// Of returns the session's presence.
func (t *Tracker) Of(session string) Status {
	t.mu.Lock()
	defer t.mu.Unlock()
	current := t.sessions[session]
	if session == "" || current == nil {
		return Status{State: Offline}
	}
	status := Status{State: Offline, Mode: current.mode, Agent: current.agent}
	age := t.now().Sub(current.detachedAt)
	isBusy := current.reason == ReasonComments || (current.reason == ReasonGone && current.mode == ModeHold)
	switch {
	case current.attached, current.reason == ReasonTimeout && age < roundGap:
		status.State = Listening
	case isBusy && age < workingGrace:
		status.State = Working
	}
	return status
}

func stopTimer(e *entry) {
	if e.timer != nil {
		e.timer.Stop()
		e.timer = nil
	}
}
