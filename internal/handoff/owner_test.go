package handoff

import (
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/souvikinator/fusen/internal/presence"
	"github.com/souvikinator/fusen/internal/store"
)

// alive says which pids count as running processes.
type alive struct {
	mu   sync.Mutex
	pids map[int]bool
}

func (a *alive) set(pid int, running bool) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.pids[pid] = running
}

func (a *alive) exists(pid int) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.pids[pid]
}

func newOwnedFixture(t *testing.T, running ...int) (*fixture, *alive) {
	t.Helper()
	f := newFixture(t)
	a := &alive{pids: map[int]bool{}}
	for _, pid := range running {
		a.set(pid, true)
	}
	f.handoff.exists = a.exists
	return f, a
}

func ownedQuery(owner int) Query {
	return Query{Session: "s1", Owner: owner}
}

func TestASecondOwnerIsTurnedAwayAndTheFirstStillGetsTheComment(t *testing.T) {
	t.Parallel()
	f, _ := newOwnedFixture(t, 100, 200)
	page := f.page(t)

	first := f.waitAsync(ownedQuery(100), time.Minute)
	eventually(t, func() bool { return f.presence.Of("s1").State == presence.Listening })
	got := receive(t, f.waitAsync(ownedQuery(200), time.Minute))
	if got.err != nil || got.result.Status != StatusTaken {
		t.Fatalf("second owner got %+v", got)
	}
	if f.presence.Of("s1").State != presence.Listening {
		t.Fatal("turning the second owner away must leave the listener's presence alone")
	}
	f.send(t, page.ID, store.NewComment{Body: "for the first"})
	got = receive(t, first)
	if got.err != nil || got.result.Status != StatusComments {
		t.Fatalf("first owner got %+v", got)
	}
}

func TestTheSameOwnerListeningAgainSupersedesItsOwnListener(t *testing.T) {
	t.Parallel()
	f, _ := newOwnedFixture(t, 100)
	f.page(t)
	older := f.waitAsync(ownedQuery(100), time.Minute)
	eventually(t, func() bool { return f.presence.Of("s1").State == presence.Listening })
	f.waitAsync(ownedQuery(100), time.Minute)
	got := receive(t, older)
	if got.result.Status != StatusSuperseded {
		t.Fatalf("older got %+v", got)
	}
}

func TestAListenerWhoseOwnerIsDeadIsReplaced(t *testing.T) {
	t.Parallel()
	f, running := newOwnedFixture(t, 100, 200)
	f.page(t)
	older := f.waitAsync(ownedQuery(100), time.Minute)
	eventually(t, func() bool { return f.presence.Of("s1").State == presence.Listening })
	running.set(100, false)
	f.waitAsync(ownedQuery(200), time.Minute)
	got := receive(t, older)
	if got.result.Status != StatusSuperseded {
		t.Fatalf("older got %+v", got)
	}
}

func TestAnAgentThatLeavesTheSessionStopsListening(t *testing.T) {
	t.Parallel()
	f, _ := newOwnedFixture(t, 100)
	page := f.page(t)
	waiting := f.waitAsync(ownedQuery(100), time.Minute)
	eventually(t, func() bool { return f.presence.Of("s1").State == presence.Listening })

	failOn(t, f.handoff.SessionEnded(ownedQuery(100)))

	got := receive(t, waiting)
	if got.err != nil || got.result.Status != StatusSuperseded {
		t.Fatalf("the listener got %+v", got)
	}
	if f.presence.Of("s1").State != presence.Offline {
		t.Errorf("state = %s, want offline", f.presence.Of("s1").State)
	}
	f.send(t, page.ID, store.NewComment{Body: "for whoever comes back"})
	handed, err := f.handoff.Pull(ownedQuery(100))
	if err != nil || handed.Status != StatusComments {
		t.Errorf("the comment did not wait for the next turn: %+v %v", handed, err)
	}
}

func TestASessionLeftInOneWindowStaysConnectedInAnother(t *testing.T) {
	t.Parallel()
	f, _ := newOwnedFixture(t, 100, 200)
	page := f.page(t)
	waiting := f.waitAsync(ownedQuery(100), time.Minute)
	eventually(t, func() bool { return f.presence.Of("s1").State == presence.Listening })

	failOn(t, f.handoff.SessionEnded(ownedQuery(200)))

	f.send(t, page.ID, store.NewComment{Body: "still for the first"})
	got := receive(t, waiting)
	if got.err != nil || got.result.Status != StatusComments {
		t.Fatalf("the first window got %+v", got)
	}
}

func TestUnknownOwnersReplaceEachOther(t *testing.T) {
	t.Parallel()
	for _, c := range []struct{ first, second int }{{0, 0}, {0, 100}, {100, 0}} {
		f, _ := newOwnedFixture(t, 100)
		f.page(t)
		older := f.waitAsync(ownedQuery(c.first), time.Minute)
		eventually(t, func() bool { return f.presence.Of("s1").State == presence.Listening })
		f.waitAsync(ownedQuery(c.second), time.Minute)
		got := receive(t, older)
		if got.result.Status != StatusSuperseded {
			t.Errorf("owners %+v: older got %+v", c, got)
		}
	}
}

func TestPullLeavesCommentsToAListenerOfAnotherLiveOwner(t *testing.T) {
	t.Parallel()
	f, _ := newOwnedFixture(t, 100, 200)
	page := f.page(t)
	f.handoff.listeners["s1"] = listener{done: make(chan struct{}), owner: 100}
	f.send(t, page.ID, store.NewComment{Body: "for the listener"})

	got, err := f.handoff.Pull(ownedQuery(200))
	if err != nil || got.Status != StatusNone {
		t.Fatalf("another owner's pull got %+v %v", got, err)
	}
	handed := receive(t, f.waitAsync(ownedQuery(100), time.Minute))
	if handed.err != nil || handed.result.Status != StatusComments {
		t.Fatalf("the listener's owner got %+v", handed)
	}
}

func TestPullTakesCommentsWhenNobodyElseHoldsTheSession(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name     string
		listener int
		puller   int
		running  bool
	}{
		{"no listener", -1, 200, true},
		{"the listener's own owner", 100, 100, true},
		{"the listener's owner is dead", 100, 200, false},
		{"the listener's owner is unknown", 0, 200, true},
		{"the puller is unknown", 100, 0, true},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()
			f, running := newOwnedFixture(t, 200)
			running.set(100, c.running)
			page := f.page(t)
			if c.listener >= 0 {
				f.handoff.listeners["s1"] = listener{done: make(chan struct{}), owner: c.listener}
			}
			f.send(t, page.ID, store.NewComment{Body: "take me"})
			got, err := f.handoff.Pull(ownedQuery(c.puller))
			if err != nil || got.Status != StatusComments {
				t.Fatalf("pull got %+v %v", got, err)
			}
		})
	}
}

// notYet fails if the wait has ended, once its listener holds the session.
func notYet(t *testing.T, f *fixture, ch <-chan waited, why string) {
	t.Helper()
	eventually(t, func() bool {
		_, held := f.handoff.listenerOf("s1")
		return held
	})
	select {
	case got := <-ch:
		t.Fatalf("%s: got %+v", why, got)
	default:
	}
}

func TestACommentSentDuringATurnWaitsForTheTurnToEnd(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	page := f.page(t)
	q := Query{Session: "s1"}
	f.presence.TurnStarted("s1", "claude", 0)
	f.send(t, page.ID, store.NewComment{Body: "mid turn"})

	waiting := f.waitAsync(q, time.Minute)
	notYet(t, f, waiting, "a listener must not take comments in the middle of its owner's turn")
	if f.presence.Of("s1").State != presence.Working {
		t.Error("listening must not end the turn")
	}

	began := time.Now()
	f.presence.TurnEnded("s1", 0)
	got := receive(t, waiting)
	if got.err != nil || got.result.Status != StatusComments || !strings.Contains(got.result.Text, "mid turn") {
		t.Fatalf("after the turn got %+v", got)
	}
	took := time.Since(began)
	if took > 3*time.Second {
		t.Errorf("the hand-over took %v after the turn ended", took)
	}
}

func TestAListenerDuringATurnIsNotAnsweredAtAllAndGoesIdleWhenTheTurnEnds(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.presence.TurnStarted("s1", "claude", 0)
	waiting := f.waitAsync(Query{Session: "s1"}, time.Minute)
	notYet(t, f, waiting, "the session owns no pages, but the agent may still open one")

	f.presence.TurnEnded("s1", 0)
	got := receive(t, waiting)
	if got.err != nil || got.result.Status != StatusIdle {
		t.Fatalf("after the turn got %+v", got)
	}
}

func TestAPageOpenedDuringATurnKeepsTheListenerWaitingPastTheTurnsEnd(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	q := Query{Session: "s1"}
	f.presence.TurnStarted("s1", "claude", 0)
	waiting := f.waitAsync(q, time.Minute)
	notYet(t, f, waiting, "in a turn")

	page := f.page(t)
	f.presence.TurnEnded("s1", 0)
	f.send(t, page.ID, store.NewComment{Body: "after the turn"})
	got := receive(t, waiting)
	if got.err != nil || got.result.Status != StatusComments || !strings.Contains(got.result.Text, "after the turn") {
		t.Fatalf("got %+v", got)
	}
}

func TestPullIsNotHeldByATurn(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	page := f.page(t)
	f.presence.TurnStarted("s1", "claude", 0)
	f.send(t, page.ID, store.NewComment{Body: "for the prompt"})
	got, err := f.handoff.Pull(Query{Session: "s1"})
	if err != nil || got.Status != StatusComments {
		t.Fatalf("pull got %+v %v", got, err)
	}
}

func TestAnotherOwnersListenerIsTurnedAwayWithoutEndingItsTurn(t *testing.T) {
	t.Parallel()
	mine := os.Getpid()
	f, _ := newOwnedFixture(t, mine, 200)
	page := f.page(t)
	f.presence.TurnStarted("s1", "claude", mine)
	first := f.waitAsync(ownedQuery(200), time.Minute)
	eventually(t, func() bool {
		owner, held := f.handoff.listenerOf("s1")
		return held && owner == 200
	})

	got := receive(t, f.waitAsync(ownedQuery(mine), time.Minute))
	if got.err != nil || got.result.Status != StatusTaken {
		t.Fatalf("got %+v", got)
	}
	if !f.presence.InTurn("s1", mine) {
		t.Error("being turned away must not end the turn")
	}
	f.send(t, page.ID, store.NewComment{Body: "ends the first listener"})
	receive(t, first)
}

// listenerOf returns the agent process that listens for the session, if any listener does.
func (h *Handoff) listenerOf(session string) (owner int, held bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	listening, held := h.listeners[session]
	return listening.owner, held
}
