package handoff

import (
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"

	"github.com/souvikinator/fusen/internal/sessions"
	"github.com/souvikinator/fusen/internal/store"
)

// Two agent processes that run for as long as the tests do.
var (
	mine   = os.Getpid()
	theirs = os.Getppid()
)

func ownedQuery(owner int) Query {
	return Query{Session: "s1", Owner: owner}
}

func TestASecondOwnerIsTurnedAwayAndTheFirstStillGetsTheComment(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	page := f.page(t)

	first := f.waitAsync(ownedQuery(mine), time.Minute)
	got := receive(t, f.waitAsync(ownedQuery(theirs), time.Minute))
	if got.err != nil || got.result.Status != StatusTaken {
		t.Fatalf("second owner got %+v", got)
	}
	if f.sessions.Of("s1").State != sessions.Listening {
		t.Fatal("turning the second owner away must leave the listener alone")
	}
	f.send(t, page.ID, store.NewComment{Body: "for the first"})
	got = receive(t, first)
	if got.err != nil || got.result.Status != StatusComments {
		t.Fatalf("first owner got %+v", got)
	}
}

func TestAnAgentThatLeavesTheSessionStopsListening(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	page := f.page(t)
	waiting := f.waitAsync(ownedQuery(mine), time.Minute)

	failOn(t, f.sessions.Left(ownedQuery(mine).Process(), ""))

	got := receive(t, waiting)
	if got.err != nil || got.result.Status != StatusSuperseded {
		t.Fatalf("the listener got %+v", got)
	}
	if f.sessions.Of("s1").State != sessions.Offline {
		t.Errorf("state = %s, want offline", f.sessions.Of("s1").State)
	}
	f.send(t, page.ID, store.NewComment{Body: "for whoever comes back"})
	handed, err := f.handoff.Pull(ownedQuery(mine))
	if err != nil || handed.Status != StatusComments {
		t.Errorf("the comment did not wait for the next turn: %+v %v", handed, err)
	}
}

func TestASessionLeftInOneWindowStaysConnectedInAnother(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	page := f.page(t)
	waiting := f.waitAsync(ownedQuery(mine), time.Minute)

	failOn(t, f.sessions.Left(ownedQuery(theirs).Process(), ""))

	f.send(t, page.ID, store.NewComment{Body: "still for the first"})
	got := receive(t, waiting)
	if got.err != nil || got.result.Status != StatusComments {
		t.Fatalf("the first window got %+v", got)
	}
}

func TestPullLeavesCommentsToAListenerOfAnotherLiveOwner(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	page := f.page(t)
	f.listen(t, mine)
	f.send(t, page.ID, store.NewComment{Body: "for the listener"})

	got, err := f.handoff.Pull(ownedQuery(theirs))
	if err != nil || got.Status != StatusNone {
		t.Fatalf("another owner's pull got %+v %v", got, err)
	}
	handed := receive(t, f.waitAsync(ownedQuery(mine), time.Minute))
	if handed.err != nil || handed.result.Status != StatusComments {
		t.Fatalf("the listener's owner got %+v", handed)
	}
}

func TestPullTakesCommentsWhenNobodyElseHoldsTheSession(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		listeners []int
		puller    int
	}{
		"no listener":                     {nil, theirs},
		"the listener's own owner":        {[]int{mine}, mine},
		"the listener's owner is dead":    {[]int{deadProcess(t)}, theirs},
		"the listener's owner is unknown": {[]int{0}, theirs},
		"the puller is unknown":           {[]int{mine}, 0},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			f := newFixture(t)
			page := f.page(t)
			for _, owner := range c.listeners {
				f.listen(t, owner)
			}
			f.send(t, page.ID, store.NewComment{Body: "take me"})
			got, err := f.handoff.Pull(ownedQuery(c.puller))
			if err != nil || got.Status != StatusComments {
				t.Fatalf("pull got %+v %v", got, err)
			}
		})
	}
}

// listen makes the agent process owner listen for the session, with no wait of the handoff's.
func (f *fixture) listen(t *testing.T, owner int) {
	t.Helper()
	_, ok := f.sessions.Listen(ownedQuery(owner).Process())
	if !ok {
		t.Fatalf("process %d was turned away", owner)
	}
}

// deadProcess is the pid of a process that has exited.
func deadProcess(t *testing.T) int {
	t.Helper()
	process := exec.Command("true")
	failOn(t, process.Run())
	return process.Process.Pid
}

// notYet fails if the wait, which listens by now, has ended.
func notYet(t *testing.T, ch <-chan waited, why string) {
	t.Helper()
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
	failOn(t, f.sessions.TurnStarted(sessions.Process{Session: "s1", Agent: "claude"}, ""))
	f.send(t, page.ID, store.NewComment{Body: "mid turn"})

	waiting := f.waitAsync(q, time.Minute)
	notYet(t, waiting, "a listener must not take comments in the middle of its owner's turn")
	if f.sessions.Of("s1").State != sessions.Working {
		t.Error("listening must not end the turn")
	}

	began := time.Now()
	failOn(t, f.sessions.TurnEnded(sessions.Process{Session: "s1"}, ""))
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
	failOn(t, f.sessions.TurnStarted(sessions.Process{Session: "s1", Agent: "claude"}, ""))
	waiting := f.waitAsync(Query{Session: "s1"}, time.Minute)
	notYet(t, waiting, "the session owns no pages, but the agent may still open one")

	failOn(t, f.sessions.TurnEnded(sessions.Process{Session: "s1"}, ""))
	got := receive(t, waiting)
	if got.err != nil || got.result.Status != StatusIdle {
		t.Fatalf("after the turn got %+v", got)
	}
}

func TestAPageOpenedDuringATurnKeepsTheListenerWaitingPastTheTurnsEnd(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	q := Query{Session: "s1"}
	failOn(t, f.sessions.TurnStarted(sessions.Process{Session: "s1", Agent: "claude"}, ""))
	waiting := f.waitAsync(q, time.Minute)
	notYet(t, waiting, "in a turn")

	page := f.page(t)
	failOn(t, f.sessions.TurnEnded(sessions.Process{Session: "s1"}, ""))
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
	failOn(t, f.sessions.TurnStarted(sessions.Process{Session: "s1", Agent: "claude"}, ""))
	f.send(t, page.ID, store.NewComment{Body: "for the prompt"})
	got, err := f.handoff.Pull(Query{Session: "s1"})
	if err != nil || got.Status != StatusComments {
		t.Fatalf("pull got %+v %v", got, err)
	}
}

func TestAnotherOwnersListenerIsTurnedAwayWithoutEndingItsTurn(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	page := f.page(t)
	failOn(t, f.sessions.TurnStarted(sessions.Process{Session: "s1", Agent: "claude", Owner: mine}, ""))
	first := f.waitAsync(ownedQuery(theirs), time.Minute)

	got := receive(t, f.waitAsync(ownedQuery(mine), time.Minute))
	if got.err != nil || got.result.Status != StatusTaken {
		t.Fatalf("got %+v", got)
	}
	if !f.sessions.InTurn(ownedQuery(mine).Process()) {
		t.Error("being turned away must not end the turn")
	}
	f.send(t, page.ID, store.NewComment{Body: "ends the first listener"})
	receive(t, first)
}
