// Package sessions keeps what fusen knows of each agent session: who listens for it, which of its agent processes are
// in a turn, and what became of the asks those turns got. Everything the page shows about an agent follows from it.
package sessions

import (
	"cmp"
	"context"
	"fmt"
	"log/slog"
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

// Status is a session as the page shows it.
type Status struct {
	State State
	Agent string
}

// A Process is an agent process in one of its sessions. A session can run in several windows, each a process of its own.
type Process struct {
	Session string
	// Agent is the name of the process's agent, or "" when the caller doesn't say.
	Agent string
	// Owner is the process's pid; 0 when unknown.
	Owner int
}

type session struct {
	agent string
	// listener is the open wait for the session's comments, or nil when nobody listens.
	listener *Listener
	// awaited is the listener that ran out of time a moment ago and is about to ask again, or nil.
	awaited *Listener
	// idle ends the time between two rounds, and later the session itself. It rests while someone listens.
	idle alarm
	// turns holds the turn each agent process is in, by owner: one window's listener says nothing about another's turn.
	turns map[int]*turn
	// ended is the last named turn each agent process ended, by owner.
	ended map[int]string
	asks  map[string]*ask
}

// A Listener is one open wait for a session's comments.
type Listener struct {
	owner int
	over  chan struct{}
}

// Over is closed when the wait lost the session: a newer listener took over, or the agent process left the session.
func (l *Listener) Over() <-chan struct{} { return l.over }

// turn is one agent process working: on a prompt, or on comments its listener took.
type turn struct {
	owner int
	// unwatch stops watching the agent process, whose exit ends the turn.
	unwatch func()
	// grace ends a turn whose end never came.
	grace alarm
}

type timer interface{ Stop() bool }

// An alarm is one thing a session waits to do. Setting it again replaces what it waited for.
type alarm struct{ timer timer }

func (a *alarm) stop() {
	if a.timer != nil {
		a.timer.Stop()
		a.timer = nil
	}
}

// Tracker keeps every session; it is safe for concurrent use. Each event changes one session in one step, and only
// then tells who needs to know.
type Tracker struct {
	log *slog.Logger
	// onChange hears of a session whose Status may have changed, and unanswered of the asks an agent left.
	onChange   func(session string)
	unanswered func(asks []string) error
	updated    *signal.Broadcast
	after      func(wait time.Duration, do func()) timer
	exists     func(pid int) bool
	untilGone  func(pid int, gone func()) (unwatch func())

	mu       sync.Mutex
	sessions map[string]*session
	closed   bool
}

// New returns a Tracker that calls onChange whenever a session's Status may have changed, and unanswered with the asks
// an agent got and stopped working on without an answer.
func New(log *slog.Logger, onChange func(session string), unanswered func(asks []string) error) *Tracker {
	return &Tracker{
		log:        log,
		onChange:   onChange,
		unanswered: unanswered,
		updated:    signal.New(),
		after:      func(wait time.Duration, do func()) timer { return time.AfterFunc(wait, do) },
		exists:     proc.Exists,
		untilGone:  untilGone,
		sessions:   map[string]*session{},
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

// Changed returns a channel that closes the next time any session's Status may have changed. Take it before reading
// the state.
func (t *Tracker) Changed() <-chan struct{} { return t.updated.Wait() }

// Close stops every timer and starts no more.
func (t *Tracker) Close() {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.closed = true
	for _, s := range t.sessions {
		s.idle.stop()
		for owner := range s.turns {
			s.endTurn(owner)
		}
	}
}

// Of returns what the page shows about the session.
func (t *Tracker) Of(id string) Status {
	t.mu.Lock()
	defer t.mu.Unlock()
	s := t.sessions[id]
	switch {
	case s == nil:
		return Status{State: Offline}
	case len(s.turns) > 0:
		return Status{State: Working, Agent: s.agent}
	case s.listener != nil, s.awaited != nil:
		return Status{State: Listening, Agent: s.agent}
	default:
		return Status{State: Offline, Agent: s.agent}
	}
}

// InTurn reports whether p is in a turn.
func (t *Tracker) InTurn(p Process) bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	s := t.sessions[p.Session]
	return s != nil && s.turns[p.Owner] != nil
}

// Listen makes p the session's listener in place of an older one, or reports false when another live agent process
// holds the session. A listener also waits during a turn, so it leaves every turn as it is.
func (t *Tracker) Listen(p Process) (listener *Listener, ok bool) {
	t.mu.Lock()
	s := t.sessionOf(p)
	if t.isHeldByAnother(s, p) {
		t.mu.Unlock()
		return nil, false
	}
	if s.listener != nil {
		close(s.listener.over)
	}
	listener = &Listener{owner: p.Owner, over: make(chan struct{})}
	s.listener, s.awaited = listener, nil
	s.idle.stop()
	t.mu.Unlock()
	t.notify(p.Session)
	return listener, true
}

// HeldByAnother reports whether another live agent process listens for p's session.
func (t *Tracker) HeldByAnother(p Process) bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.isHeldByAnother(t.sessions[p.Session], p)
}

func (t *Tracker) isHeldByAnother(s *session, p Process) bool {
	if s == nil || s.listener == nil {
		return false
	}
	holder := s.listener.owner
	return holder != 0 && p.Owner != 0 && holder != p.Owner && t.exists(holder)
}

// Stopped records that a listener's wait ended, and why. One that took comments leaves its process working on them.
// A listener that lost the session before changes nothing.
func (t *Tracker) Stopped(id string, listener *Listener, reason Reason) {
	t.mu.Lock()
	s := t.sessions[id]
	isCurrent := s != nil && s.listener == listener
	if isCurrent {
		t.stopListening(id, s, reason)
	}
	t.mu.Unlock()
	if isCurrent {
		t.notify(id)
	}
}

func (t *Tracker) stopListening(id string, s *session, reason Reason) {
	stopped := s.listener
	s.listener = nil
	if reason == ReasonTimeout {
		s.awaited = stopped
		t.set(&s.idle, roundGap, func() { t.ranOut(id, s, stopped) })
		return
	}
	if reason == ReasonComments {
		t.startTurn(id, s, stopped.owner)
	}
	t.forgetLater(id, s)
}

// TurnStarted records that p started a turn, such as a prompt typed in its terminal, which takes the asks p was handed
// before. name is the agent's own name for the turn, or "". The session works until the turn ends, even while a
// listener from before waits for comments. The start of a named turn can come after its end: Claude does not wait for
// the hook that reports it, which may have fusen to start first. Such a turn is over.
func (t *Tracker) TurnStarted(p Process, name string) error {
	return t.change(p, func(s *session) (isNews bool) {
		s.asksOf(p.Owner, (*ask).receive)
		if name != "" && s.ended[p.Owner] == name {
			s.asksOf(p.Owner, (*ask).endTurn)
			return false
		}
		t.startTurn(p.Session, s, p.Owner)
		return true
	})
}

// TurnEnded records that p's turn, with this name if it has one, ended. The asks it got have no answer coming.
func (t *Tracker) TurnEnded(p Process, name string) error {
	return t.change(p, func(s *session) (isNews bool) {
		s.nameEnded(p.Owner, name)
		s.asksOf(p.Owner, (*ask).endTurn)
		return s.endTurn(p.Owner)
	})
}

// Left records that p went on with another session. Its listener is let go, as fusen refuses what the agent would now
// answer to this session's pages. name is the turn it left in, if it has one.
func (t *Tracker) Left(p Process, name string) error {
	return t.change(p, func(s *session) (isNews bool) {
		if s.listener != nil && !t.isHeldByAnother(s, p) {
			close(s.listener.over)
			t.stopListening(p.Session, s, ReasonGone)
			isNews = true
		}
		s.nameEnded(p.Owner, name)
		s.dropOwner(p.Owner)
		return s.endTurn(p.Owner) || isNews
	})
}

// change runs do on p's session in one step, and then tells what came of it: whether the page may show something else
// now (isNews), and the asks nobody will answer.
func (t *Tracker) change(p Process, do func(s *session) (isNews bool)) error {
	t.mu.Lock()
	s := t.sessionOf(p)
	isNews := do(s)
	left := s.takeUnanswered()
	t.mu.Unlock()
	return t.tell(p.Session, isNews, left)
}

func (t *Tracker) tell(id string, isNews bool, left []string) error {
	if isNews {
		t.notify(id)
	}
	return t.mark(left)
}

func (t *Tracker) mark(left []string) error {
	if len(left) == 0 {
		return nil
	}
	err := t.unanswered(left)
	if err != nil {
		return fmt.Errorf("mark unanswered asks: %w", err)
	}
	return nil
}

func (t *Tracker) notify(id string) {
	t.updated.Notify()
	t.onChange(id)
}

// sessionOf returns p's session, which fusen knows from its first event on.
func (t *Tracker) sessionOf(p Process) *session {
	s := t.sessions[p.Session]
	if s == nil {
		s = &session{turns: map[int]*turn{}, ended: map[int]string{}, asks: map[string]*ask{}}
		t.sessions[p.Session] = s
		t.forgetLater(p.Session, s)
	}
	s.agent = cmp.Or(p.Agent, s.agent)
	return s
}

// startTurn records that owner started a turn. The turn ends when owner exits; one whose owner isn't known, or whose
// end never came, ends after the grace.
func (t *Tracker) startTurn(id string, s *session, owner int) {
	s.endTurn(owner)
	started := &turn{owner: owner, unwatch: func() {}}
	s.turns[owner] = started
	if t.closed {
		return
	}
	if owner > 0 {
		started.unwatch = t.untilGone(owner, func() { t.lostTurn(id, s, started, func() { s.dropOwner(owner) }) })
	}
	t.set(&started.grace, workingGrace, func() { t.lostTurn(id, s, started, func() { s.giveUpOn(owner) }) })
}

// lostTurn ends a turn nobody reported the end of, unless it ended after all. settle says what that means for the asks
// its process got.
func (t *Tracker) lostTurn(id string, s *session, lost *turn, settle func()) {
	t.mu.Lock()
	if s.turns[lost.owner] != lost {
		t.mu.Unlock()
		return
	}
	s.endTurn(lost.owner)
	settle()
	left := s.takeUnanswered()
	t.mu.Unlock()
	err := t.tell(id, true, left)
	if err != nil {
		t.log.Error("a turn ended without word of it", "session", id, "err", err)
	}
}

// endTurn forgets owner's turn and reports whether there was one.
func (s *session) endTurn(owner int) bool {
	ended, ok := s.turns[owner]
	if !ok {
		return false
	}
	ended.unwatch()
	ended.grace.stop()
	delete(s.turns, owner)
	return true
}

func (s *session) nameEnded(owner int, name string) {
	if name != "" {
		s.ended[owner] = name
	}
}

func (t *Tracker) set(a *alarm, wait time.Duration, do func()) {
	a.stop()
	if !t.closed {
		a.timer = t.after(wait, do)
	}
}

// ranOut tells the page that a listener between rounds never came back.
func (t *Tracker) ranOut(id string, s *session, listener *Listener) {
	t.mu.Lock()
	isGone := s.awaited == listener
	if isGone {
		s.awaited = nil
		t.forgetLater(id, s)
	}
	t.mu.Unlock()
	if isGone {
		t.notify(id)
	}
}

func (t *Tracker) forgetLater(id string, s *session) {
	t.set(&s.idle, forgetAfter, func() { t.forget(id, s) })
}

// forget drops a session nobody listened for in a while. One in a turn is in use: it gets as long again.
func (t *Tracker) forget(id string, s *session) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.sessions[id] != s || s.listener != nil || s.awaited != nil {
		return
	}
	if len(s.turns) > 0 {
		t.forgetLater(id, s)
		return
	}
	delete(t.sessions, id)
}
