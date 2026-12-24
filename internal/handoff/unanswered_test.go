package handoff

import (
	"errors"
	"os/exec"
	"sync"
	"testing"
	"time"

	"github.com/souvikinator/fusen/internal/sessions"
	"github.com/souvikinator/fusen/internal/store"
)

// asked is a page with one ask on it and the agent process that will get it.
type asked struct {
	f      *fixture
	page   store.Page
	query  Query
	handed Result
	// kill ends the agent process, for a query that names one.
	kill func()
}

func newAsked(t *testing.T, agent string) *asked {
	t.Helper()
	f := newFixture(t)
	page := f.page(t)
	f.send(t, page.ID, store.NewComment{Body: "Is the chart right?"})
	return &asked{f: f, page: page, query: Query{Session: "s1", Agent: agent}}
}

// newAskedOf is newAsked with an agent process that runs until it is killed.
func newAskedOf(t *testing.T, agent string) *asked {
	t.Helper()
	a := newAsked(t, agent)
	process := exec.Command("sleep", "60")
	failOn(t, process.Start())
	a.query.Owner = process.Process.Pid
	a.kill = sync.OnceFunc(func() {
		failOn(t, process.Process.Kill())
		_, err := process.Process.Wait()
		failOn(t, err)
	})
	t.Cleanup(a.kill)
	return a
}

func (a *asked) thread(t *testing.T) store.Thread {
	t.Helper()
	threads := a.f.store.Threads(a.page.ID)
	if len(threads) != 1 {
		t.Fatalf("threads: %+v", threads)
	}
	return threads[0]
}

// run plays the events of one flow, in order, and checks the mark where a step says to.
func (a *asked) run(t *testing.T, steps ...string) {
	t.Helper()
	for _, step := range steps {
		switch step {
		case "handover":
			handed, err := a.f.handoff.Pull(a.query)
			if err != nil || handed.Status != StatusComments {
				t.Fatalf("handover: %+v %v", handed, err)
			}
			a.handed = handed
		case "confirm":
			_, err := a.f.handoff.Confirm(a.handed.Handoff)
			failOn(t, err)
		case "release":
			_, err := a.f.handoff.Release(a.handed.Handoff)
			failOn(t, err)
		case "start":
			failOn(t, a.f.sessions.TurnStarted(a.query.Process(), a.query.Turn))
		case "end":
			failOn(t, a.f.sessions.TurnEnded(a.query.Process(), a.query.Turn))
		case "wake":
			woken := receive(t, a.f.waitAsync(a.query, time.Minute))
			if woken.err != nil || woken.result.Status != StatusComments {
				t.Fatalf("wake: %+v", woken)
			}
			a.handed = woken.result
		case "gone":
			a.kill()
			eventually(t, func() bool { return !a.f.sessions.InTurn(a.query.Process()) })
		case "late start":
			failOn(t, a.f.sessions.TurnStarted(a.query.Process(), a.query.Turn))
			if a.f.sessions.Of(a.query.Session).State == sessions.Working {
				t.Fatalf("after %v the agent still works on a turn that is over", steps)
			}
		case "left":
			failOn(t, a.f.sessions.Left(a.query.Process(), a.query.Turn))
		case "reply":
			_, err := a.f.store.AddComment(a.page.ID, store.NewComment{Body: "It is.", ParentID: a.thread(t).ID, Author: store.AuthorAgent})
			failOn(t, err)
		case "marked":
			if a.thread(t).UnansweredAt == nil {
				t.Fatalf("after %v the ask is not marked", steps)
			}
		case "unmarked":
			if a.thread(t).UnansweredAt != nil {
				t.Fatalf("the ask is marked too early, before the next step of %v", steps)
			}
		default:
			t.Fatalf("unknown step %q", step)
		}
	}
}

func failOn(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func TestAnAskIsMarkedWhenTheTurnThatGotItEndsWithoutAnAnswer(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		name  string
		agent string
		steps []string
	}{
		{
			// The hook wakes Claude with the ask: delivery is confirmed before the woken turn starts.
			"claude is woken by the listener's exit code",
			"claude",
			[]string{"handover", "confirm", "unmarked", "start", "unmarked", "end", "marked"},
		},
		{
			// The plugin posts the message, and its turn starts about when the post resolves.
			"a plugin agent's turn starts before the post is confirmed",
			"pi",
			[]string{"handover", "start", "confirm", "unmarked", "end", "marked"},
		},
		{
			// OpenCode's blocking prompt resolves only when its turn is over.
			"a plugin agent's post is confirmed after its turn ended",
			"opencode",
			[]string{"handover", "start", "end", "unmarked", "confirm", "marked"},
		},
		{
			// Pi reports a turn's end twice, and the second report can follow the hand-over.
			"the end of the turn before the one that gets the ask marks nothing",
			"omp",
			[]string{"handover", "end", "unmarked", "confirm", "end", "unmarked", "start", "unmarked", "end", "marked"},
		},
		{
			// The daemon starts the turn and the listener confirms once the daemon accepted it.
			"codex's daemon starts the turn before the confirm arrives",
			"codex",
			[]string{"handover", "start", "confirm", "end", "marked"},
		},
	} {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()
			newAsked(t, c.agent).run(t, c.steps...)
		})
	}
}

func TestATurnWhoseStartIsReportedAfterItsEndIsOver(t *testing.T) {
	t.Parallel()
	a := newAsked(t, "claude")
	a.query.Turn = "first"
	a.run(t, "handover", "confirm", "end", "unmarked", "late start", "marked")

	a.query.Turn = "second"
	a.run(t, "start")
	if a.f.sessions.Of(a.query.Session).State != sessions.Working {
		t.Error("the next turn does not show as working")
	}
}

func TestAnAskTheAgentAnsweredIsNeverMarked(t *testing.T) {
	t.Parallel()
	for name, steps := range map[string][]string{
		"the answer comes in the turn":                    {"handover", "confirm", "start", "reply", "end", "unmarked"},
		"the answer comes before a late confirm":          {"handover", "start", "reply", "end", "confirm", "unmarked"},
		"the answer comes before the process goes away":   {"wake", "confirm", "reply", "gone", "unmarked"},
		"the turn end is reported twice after the answer": {"handover", "confirm", "start", "reply", "end", "end", "unmarked"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			newAskedOf(t, "claude").run(t, steps...)
		})
	}
}

func TestAnAnswerThatComesLaterTakesTheMarkOff(t *testing.T) {
	t.Parallel()
	a := newAsked(t, "claude")
	a.run(t, "handover", "confirm", "start", "end", "marked", "reply", "unmarked")
}

func TestAnAskIsMarkedWhenTheProcessThatGotItGoesAway(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		name   string
		agent  string
		steps  []string
		marked bool
	}{
		{"killed in its turn", "pi", []string{"wake", "confirm", "start", "gone"}, true},
		{"killed before its turn started", "claude", []string{"wake", "confirm", "gone"}, true},
		{"on to another session in its turn", "claude", []string{"wake", "confirm", "start", "left"}, true},
		{"killed before the hand-over was confirmed", "claude", []string{"wake", "gone", "confirm"}, false},
		{"codex's daemon died in its turn", "codex", []string{"wake", "confirm", "start", "gone"}, true},
	} {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()
			a := newAskedOf(t, c.agent)
			a.run(t, c.steps...)
			marked := a.thread(t).UnansweredAt != nil
			if marked != c.marked {
				t.Errorf("marked = %v, want %v", marked, c.marked)
			}
		})
	}
}

func TestAHandOverThatFailedMarksNothing(t *testing.T) {
	t.Parallel()
	a := newAsked(t, "pi")
	a.run(t, "handover", "release", "start", "end", "unmarked")
	got := a.thread(t)
	if got.Status != store.CommentSent {
		t.Errorf("the ask goes back to the queue: %+v", got)
	}
}

func TestAnAskHandedToATurnThatIsStartingIsMarkedWhenThatTurnEnds(t *testing.T) {
	t.Parallel()
	// A typed prompt's hook asks for waiting comments while its own turn starts: the turn may be
	// reported before or after the hand-over.
	for name, steps := range map[string][]string{
		"the turn is reported first": {"start", "handover", "confirm", "end", "marked"},
		"the hand-over is first":     {"handover", "confirm", "start", "end", "marked"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			newAsked(t, "claude").run(t, steps...)
		})
	}
}

func TestAListenerWaitingForTheTurnToEndHandsTheAskToTheNextTurn(t *testing.T) {
	t.Parallel()
	a := newAsked(t, "pi")
	failOn(t, a.f.sessions.TurnStarted(a.query.Process(), a.query.Turn))
	waiting := a.f.waitAsync(a.query, time.Minute)
	failOn(t, a.f.sessions.TurnEnded(a.query.Process(), a.query.Turn))
	got := receive(t, waiting)
	if got.err != nil || got.result.Status != StatusComments {
		t.Fatalf("wait: %+v", got)
	}
	a.handed = got.result
	a.run(t, "unmarked", "confirm", "start", "end", "marked")
}

func TestAnAskNobodyAnsweredBeforeARestartStaysDeliveredAndANewTurnMarksNothing(t *testing.T) {
	t.Parallel()
	a := newAsked(t, "claude")
	a.run(t, "handover", "confirm")
	restarted := newTracker(a.f.store)
	failOn(t, restarted.TurnStarted(a.query.Process(), ""))
	failOn(t, restarted.TurnEnded(a.query.Process(), ""))
	got := a.thread(t)
	if got.UnansweredAt != nil || got.Status != store.CommentDelivered {
		t.Errorf("a restart forgot the turns: the ask stays as it was: %+v", got)
	}
}

func TestAskingAgainHandsTheSameAskOverOnTheNextListen(t *testing.T) {
	t.Parallel()
	a := newAsked(t, "claude")
	_, err := a.f.store.AskAgain(a.page.ID, a.thread(t).ID)
	if !errors.Is(err, store.ErrNotUnanswered) {
		t.Fatalf("asking again before the ask was marked: %v", err)
	}
	a.run(t, "handover", "confirm", "start", "end", "marked")
	root := a.thread(t)

	_, err = a.f.store.AskAgain(a.page.ID, root.ID)
	failOn(t, err)
	got := a.thread(t)
	if got.Status != store.CommentSent || got.UnansweredAt != nil || got.DeliveredAt != nil || got.ID != root.ID {
		t.Fatalf("after asking again: %+v", got)
	}
	again, err := a.f.handoff.Pull(a.query)
	if err != nil || again.Status != StatusComments {
		t.Fatalf("the next listen got %+v %v", again, err)
	}
	a.handed = again
	a.run(t, "confirm", "start", "end", "marked")
}
