// Package presence works out whether an agent session can hear the owner right now.
package presence

import (
	"cmp"
	"context"
	"sync"
	"time"

	"github.com/souvikinator/fusen/internal/proc"
	"github.com/souvikinator/fusen/internal/signal"
)

// State is what the page shows about a session.
type State string

// States.
const (
	Listening State = "listening"
	Working   State = "working"
	Offline   State = "offline"
)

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
	// forgetAfter is how long fusen remembers a session nobody listens for, to show its agent.
	forgetAfter = 2 * workingGrace
)

// Status is a session's presence as the page shows it.
type Status struct {
	State State
	Agent string
}

type entry struct {
	agent      string
	attached   bool
	reason     Reason
	detachedAt time.Time
	timer      timer
	// turns holds the turn each of the session's agent processes (0: not known) is in. A session can run
	// in several windows, so one window's listener says nothing about another's turn.
	turns     map[int]*turn
	turnTimer timer
}

// turn is one agent process working: on a prompt, or on comments its listener took.
type turn struct {
	since time.Time
	// unwatch stops watching the agent process, whose exit ends the turn.
	unwatch func()
}

type timer interface{ Stop() bool }

// Tracker remembers every session's listener; it is safe for concurrent use.
type Tracker struct {
	onChange  func(session string)
	onGone    func(session string, owner int)
	updated   *signal.Broadcast
	now       func() time.Time
	after     func(wait time.Duration, do func()) timer
	untilGone func(pid int, gone func()) (unwatch func())

	mu       sync.Mutex
	sessions map[string]*entry
	closed   bool
}

// New returns a Tracker that calls onChange whenever a session's presence may have changed.
func New(onChange func(session string)) *Tracker {
	return &Tracker{
		onChange:  onChange,
		onGone:    func(string, int) {},
		updated:   signal.New(),
		now:       time.Now,
		after:     func(wait time.Duration, do func()) timer { return time.AfterFunc(wait, do) },
		untilGone: untilGone,
		sessions:  map[string]*entry{},
	}
}

// untilGone calls gone once process pid exits, unless unwatch is called first.
func untilGone(pid int, gone func()) (unwatch func()) {
	watching, unwatch := context.WithCancel(context.Background())
	alive, stop := proc.WhileAlive(watching, pid)
	go func() {
		<-alive.Done()
		if watching.Err() == nil {
			gone()
		}
		stop()
	}()
	return unwatch
}

// WhenOwnerGone calls gone when the agent process of a turn exits while the turn runs. Call it before
// the Tracker is used.
func (t *Tracker) WhenOwnerGone(gone func(session string, owner int)) { t.onGone = gone }

// Changed returns a channel that closes the next time any session's presence may have changed. Take it
// before reading the state.
func (t *Tracker) Changed() <-chan struct{} { return t.updated.Wait() }

func (t *Tracker) notify(session string) {
	t.updated.Notify()
	t.onChange(session)
}

// Close stops every timer and starts no more.
func (t *Tracker) Close() {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.closed = true
	for _, e := range t.sessions {
		stopTimer(e)
		stopTurnTimer(e)
		for owner := range e.turns {
			e.endTurn(owner)
		}
	}
}

// Attach records that a listener started. A listener also waits during a turn, so attaching leaves
// every agent process's turn as it is.
func (t *Tracker) Attach(session, agent string) {
	t.mu.Lock()
	next := &entry{agent: agent, attached: true}
	previous := t.sessions[session]
	if previous != nil {
		stopTimer(previous)
		next.agent = cmp.Or(agent, previous.agent)
		next.turns, next.turnTimer = previous.turns, previous.turnTimer
	}
	t.sessions[session] = next
	t.mu.Unlock()
	t.notify(session)
}

// Detach records that the session's listener, in agent process owner (0: not known), stopped, and why.
// A listener that took comments leaves its process working on them.
func (t *Tracker) Detach(session string, reason Reason, owner int) {
	t.mu.Lock()
	current := t.sessions[session]
	if current == nil || !current.attached {
		t.mu.Unlock()
		return
	}
	current.attached = false
	current.reason = reason
	current.detachedAt = t.now()
	switch reason {
	case ReasonTimeout:
		t.arm(current, roundGap, func() { t.ranOut(session, current) })
	case ReasonComments:
		t.startTurn(session, current, owner)
		t.forgetLater(session, current)
	default:
		t.forgetLater(session, current)
	}
	t.mu.Unlock()
	t.notify(session)
}

// TurnStarted records that owner, an agent process of the session (0: not known), started a turn, such
// as a prompt typed in its terminal. The session works until that turn ends, even while a listener from
// before waits for comments.
func (t *Tracker) TurnStarted(session, agent string, owner int) {
	if session == "" {
		return
	}
	t.mu.Lock()
	current := t.sessions[session]
	if current == nil {
		current = &entry{agent: agent, reason: ReasonIdle}
		t.sessions[session] = current
		t.forgetLater(session, current)
	}
	t.startTurn(session, current, owner)
	t.mu.Unlock()
	t.notify(session)
}

// startTurn records that owner started a turn. The turn ends when owner exits; one whose owner isn't
// known, or whose end never came, stops showing as working after the grace.
func (t *Tracker) startTurn(session string, e *entry, owner int) {
	if e.turns == nil {
		e.turns = map[int]*turn{}
	}
	e.endTurn(owner)
	started := &turn{since: t.now()}
	if owner > 0 && !t.closed {
		started.unwatch = t.untilGone(owner, func() { t.ownerGone(session, owner, started) })
	}
	e.turns[owner] = started
	stopTurnTimer(e)
	if !t.closed {
		e.turnTimer = t.after(workingGrace, func() { t.notify(session) })
	}
}

// ownerGone ends the turn whose agent process exited, unless that turn already ended.
func (t *Tracker) ownerGone(session string, owner int, gone *turn) {
	t.mu.Lock()
	current := t.sessions[session]
	isCurrent := current != nil && current.turns[owner] == gone
	if isCurrent {
		delete(current.turns, owner)
	}
	t.mu.Unlock()
	if isCurrent {
		t.notify(session)
		t.onGone(session, owner)
	}
}

// TurnEnded records that owner's turn ended.
func (t *Tracker) TurnEnded(session string, owner int) {
	t.mu.Lock()
	current := t.sessions[session]
	wasInTurn := current != nil && current.endTurn(owner)
	t.mu.Unlock()
	if wasInTurn {
		t.notify(session)
	}
}

// endTurn forgets owner's turn and reports whether there was one.
func (e *entry) endTurn(owner int) bool {
	ended, ok := e.turns[owner]
	if !ok {
		return false
	}
	if ended.unwatch != nil {
		ended.unwatch()
	}
	delete(e.turns, owner)
	return true
}

func (t *Tracker) arm(e *entry, wait time.Duration, do func()) {
	stopTimer(e)
	if !t.closed {
		e.timer = t.after(wait, do)
	}
}

// ranOut tells the page a listener between long-poll rounds never came back.
func (t *Tracker) ranOut(session string, gone *entry) {
	t.mu.Lock()
	stays := t.sessions[session] == gone
	if stays {
		t.forgetLater(session, gone)
	}
	t.mu.Unlock()
	if stays {
		t.notify(session)
	}
}

func (t *Tracker) forgetLater(session string, gone *entry) {
	t.arm(gone, forgetAfter, func() { t.forget(session, gone) })
}

// forget drops a session nobody listened for in a while. One in a turn is in use: it gets as long again.
func (t *Tracker) forget(session string, gone *entry) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.sessions[session] != gone {
		return
	}
	if gone.isInTurn(t.now()) {
		t.forgetLater(session, gone)
		return
	}
	for owner := range gone.turns {
		gone.endTurn(owner)
	}
	delete(t.sessions, session)
}

// InTurn reports whether owner, an agent process of the session (0: not known), is in a turn.
func (t *Tracker) InTurn(session string, owner int) bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	current := t.sessions[session]
	if current == nil {
		return false
	}
	running, ok := current.turns[owner]
	return ok && running.isRunning(t.now())
}

// Of returns the session's presence.
func (t *Tracker) Of(session string) Status {
	t.mu.Lock()
	defer t.mu.Unlock()
	current := t.sessions[session]
	if session == "" || current == nil {
		return Status{State: Offline}
	}
	status := Status{State: Offline, Agent: current.agent}
	now := t.now()
	switch {
	case current.isInTurn(now):
		status.State = Working
	case current.attached, current.reason == ReasonTimeout && now.Sub(current.detachedAt) < roundGap:
		status.State = Listening
	}
	return status
}

// isRunning is false once the turn has outlasted the grace: its end probably never came.
func (r *turn) isRunning(now time.Time) bool { return now.Sub(r.since) < workingGrace }

func (e *entry) isInTurn(now time.Time) bool {
	for _, each := range e.turns {
		if each.isRunning(now) {
			return true
		}
	}
	return false
}

func stopTurnTimer(e *entry) {
	if e.turnTimer != nil {
		e.turnTimer.Stop()
		e.turnTimer = nil
	}
}

func stopTimer(e *entry) {
	if e.timer != nil {
		e.timer.Stop()
		e.timer = nil
	}
}
