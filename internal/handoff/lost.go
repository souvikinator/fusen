package handoff

import (
	"fmt"
	"sync"

	"github.com/souvikinator/fusen/internal/agents"
	"github.com/souvikinator/fusen/internal/store"
)

// lost finds the asks an agent got and then stopped working on without answering. It follows each ask
// handed to an agent process, in memory, through the turn that takes it:
//
//	handed over ─► received: the process's next turn starts (or is running when a prompt takes the ask)
//	               ─► over: that turn ends, or the process goes away
//
// An ask that is over and confirmed delivered, with no answer in its thread, is marked unanswered.
//
// A turn that ends before the receiving one starts belongs to an earlier prompt, so it marks nothing.
// A hand-over only goes out between turns, so the receiving turn is the next one the process starts.
// What a restart of fusen forgets (the turns, and this list) is never guessed at: such an ask stays
// delivered.
type lost struct {
	store *store.Store

	mu   sync.Mutex
	asks map[string]*following
}

// following is where one handed-over ask stands.
type following struct {
	handoff   string
	session   string
	agent     string
	owner     int
	received  bool
	confirmed bool
	over      bool
}

func newLost(st *store.Store) *lost { return &lost{store: st, asks: map[string]*following{}} }

// handed follows asks just handed to the agent process q.Owner under one hand-over, replacing what it
// knew of them from an earlier hand-over.
func (l *lost) handed(q Query, handoffID string, asks []store.Comment) {
	l.mu.Lock()
	defer l.mu.Unlock()
	for i := range asks {
		l.asks[asks[i].ID] = &following{handoff: handoffID, session: q.Session, agent: q.Agent, owner: q.Owner}
	}
}

// joinedTurn notes that the turn that is running takes the asks of a hand-over.
func (l *lost) joinedTurn(handoffID string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	for _, each := range l.asks {
		if each.handoff == handoffID {
			each.received = true
		}
	}
}

func (l *lost) turnStarted(session string, owner int) {
	l.mu.Lock()
	defer l.mu.Unlock()
	for _, each := range l.of(session, owner) {
		each.received = true
	}
}

func (l *lost) turnEnded(session string, owner int) error {
	return l.update(func() {
		for _, each := range l.of(session, owner) {
			each.over = each.over || each.received
		}
	})
}

// ownerGone is the end of every ask handed to the process, unless the agent's turns outlive it.
func (l *lost) ownerGone(session string, owner int) error {
	return l.update(func() {
		for id, each := range l.of(session, owner) {
			driver, known := agents.Named(each.agent)
			switch {
			case known && driver.TurnsSurviveQuit():
			case each.confirmed:
				each.over = true
			default:
				delete(l.asks, id)
			}
		}
	})
}

func (l *lost) confirmed(handoffID string) error {
	return l.update(func() {
		for _, each := range l.asks {
			if each.handoff == handoffID {
				each.confirmed = true
			}
		}
	})
}

func (l *lost) released(handoffID string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	for id, each := range l.asks {
		if each.handoff == handoffID {
			delete(l.asks, id)
		}
	}
}

// of returns the asks handed to one agent process, by id.
func (l *lost) of(session string, owner int) map[string]*following {
	found := map[string]*following{}
	for id, each := range l.asks {
		if each.session == session && each.owner == owner {
			found[id] = each
		}
	}
	return found
}

// update changes what is followed, then marks the asks that are over and confirmed, and forgets them.
func (l *lost) update(change func()) error {
	l.mu.Lock()
	change()
	var done []string
	for id, each := range l.asks {
		if each.over && each.confirmed {
			done = append(done, id)
			delete(l.asks, id)
		}
	}
	l.mu.Unlock()
	if len(done) == 0 {
		return nil
	}
	err := l.store.MarkUnanswered(done)
	if err != nil {
		return fmt.Errorf("mark unanswered asks: %w", err)
	}
	return nil
}
