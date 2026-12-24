package sessions

import (
	"errors"
	"log/slog"
	"os/exec"
	"slices"
	"sync"
	"testing"
	"time"
)

type clock struct {
	mu     sync.Mutex
	now    time.Time
	timers []*fakeTimer
}

type fakeTimer struct {
	clock *clock
	due   time.Time
	do    func()
}

func (f *fakeTimer) Stop() bool {
	f.clock.mu.Lock()
	defer f.clock.mu.Unlock()
	waiting := f.do != nil
	f.do = nil
	return waiting
}

func (c *clock) After(wait time.Duration, do func()) timer {
	c.mu.Lock()
	defer c.mu.Unlock()
	started := &fakeTimer{clock: c, due: c.now.Add(wait), do: do}
	c.timers = append(c.timers, started)
	return started
}

func (c *clock) Advance(d time.Duration) {
	c.mu.Lock()
	c.now = c.now.Add(d)
	var due []func()
	for _, each := range c.timers {
		if each.do != nil && !each.due.After(c.now) {
			due = append(due, each.do)
			each.do = nil
		}
	}
	c.mu.Unlock()
	for _, do := range due {
		do()
	}
}

func (c *clock) Waiting() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	waiting := 0
	for _, each := range c.timers {
		if each.do != nil {
			waiting++
		}
	}
	return waiting
}

// processes stands in for the agent processes the tracker watches.
type processes struct {
	mu       sync.Mutex
	watchers map[int][]func()
}

func (p *processes) untilGone(pid int, gone func()) func() {
	p.mu.Lock()
	defer p.mu.Unlock()
	called := false
	once := func() {
		p.mu.Lock()
		wasCalled := called
		called = true
		p.mu.Unlock()
		if !wasCalled {
			gone()
		}
	}
	p.watchers[pid] = append(p.watchers[pid], once)
	return func() {
		p.mu.Lock()
		defer p.mu.Unlock()
		called = true
	}
}

// exit ends process pid, telling everyone watching it.
func (p *processes) exit(pid int) {
	p.mu.Lock()
	watchers := p.watchers[pid]
	delete(p.watchers, pid)
	p.mu.Unlock()
	for _, gone := range watchers {
		gone()
	}
}

// lab is a Tracker whose clock and agent processes a test moves by hand.
type lab struct {
	*Tracker
	*clock

	procs *processes
	t     *testing.T
	// told holds the sessions the page heard of, and left the asks marked unanswered.
	told []string
	left []string
}

func newLab(t *testing.T) *lab {
	t.Helper()
	l := &lab{t: t, clock: &clock{now: time.Date(2026, 11, 14, 12, 0, 0, 0, time.UTC)}}
	l.procs = &processes{watchers: map[int][]func(){}}
	l.Tracker = New(slog.New(slog.DiscardHandler), func(id string) { l.told = append(l.told, id) }, func(asks []string) error {
		l.left = append(l.left, asks...)
		return nil
	})
	l.after, l.untilGone = l.After, l.procs.untilGone
	l.exists = func(int) bool { return true }
	return l
}

func of(id, agent string, owner int) Process { return Process{Session: id, Agent: agent, Owner: owner} }

func (l *lab) listen(p Process) *Listener {
	l.t.Helper()
	listener, ok := l.Listen(p)
	if !ok {
		l.t.Fatalf("%+v was turned away", p)
	}
	return listener
}

// listened is a listener of p that came and stopped.
func (l *lab) listened(p Process, reason Reason) {
	l.t.Helper()
	l.Stopped(p.Session, l.listen(p), reason)
}

func (l *lab) turnStarted(p Process) {
	l.t.Helper()
	err := l.TurnStarted(p, "")
	if err != nil {
		l.t.Fatal(err)
	}
}

func (l *lab) turnEnded(p Process) {
	l.t.Helper()
	err := l.TurnEnded(p, "")
	if err != nil {
		l.t.Fatal(err)
	}
}

func (l *lab) wants(want Status, when string) {
	l.t.Helper()
	got := l.Of("s")
	if got != want {
		l.t.Errorf("%s: got %+v, want %+v", when, got, want)
	}
}

func TestWhatThePageShowsOnceAListenerStopped(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name   string
		reason Reason
		after  time.Duration
		want   State
	}{
		{"between long-poll rounds", ReasonTimeout, 5 * time.Second, Listening},
		{"a round that never came back", ReasonTimeout, 20 * time.Second, Offline},
		{"handed comments over", ReasonComments, time.Minute, Working},
		{"handed comments over long ago", ReasonComments, 3 * time.Hour, Offline},
		{"a listener went away", ReasonGone, time.Second, Offline},
		{"nothing left to review", ReasonIdle, time.Second, Offline},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			l := newLab(t)
			l.listened(of("s", "claude", 0), tc.reason)
			l.Advance(tc.after)
			l.wants(Status{State: tc.want, Agent: "claude"}, "after "+tc.after.String())
		})
	}
}

func TestAListenerIsListeningAndKeepsItsAgent(t *testing.T) {
	t.Parallel()
	l := newLab(t)
	got := l.Of("")
	if got.State != Offline {
		t.Fatalf("no session: %+v", got)
	}
	l.listened(of("s", "codex", 0), ReasonTimeout)
	l.listen(of("s", "", 0))
	l.wants(Status{State: Listening, Agent: "codex"}, "a listener that doesn't name its agent")
}

func TestANewerListenerTakesTheSessionFromTheOlder(t *testing.T) {
	t.Parallel()
	for _, owners := range [][2]int{{0, 0}, {0, 100}, {100, 0}, {100, 100}} {
		l := newLab(t)
		older := l.listen(of("s", "claude", owners[0]))
		newer := l.listen(of("s", "claude", owners[1]))
		if !isOver(older) || isOver(newer) {
			t.Errorf("owners %v: older over %v, newer over %v", owners, isOver(older), isOver(newer))
		}
		l.Stopped("s", older, ReasonGone)
		l.wants(Status{State: Listening, Agent: "claude"}, "once the older one noticed")
	}
}

func TestAnotherLiveProcessKeepsTheSession(t *testing.T) {
	t.Parallel()
	l := newLab(t)
	alive := true
	l.exists = func(int) bool { return alive }
	first := l.listen(of("s", "claude", 100))
	other := of("s", "claude", 200)
	_, ok := l.Listen(other)
	if ok || isOver(first) || !l.HeldByAnother(other) || l.HeldByAnother(of("s", "claude", 100)) {
		t.Fatal("process 200 took the session from process 100, which still runs")
	}
	alive = false
	if l.HeldByAnother(other) {
		t.Error("a dead process holds the session")
	}
	l.listen(other)
	if !isOver(first) {
		t.Error("the dead process's listener was not let go")
	}
}

func isOver(listener *Listener) bool {
	select {
	case <-listener.Over():
		return true
	default:
		return false
	}
}

func TestTellsWhenAStateRunsOut(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name   string
		reason Reason
		lasts  time.Duration
	}{
		{"listening between long-poll rounds", ReasonTimeout, roundGap},
		{"working on comments", ReasonComments, workingGrace},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			l := newLab(t)
			l.listened(of("s", "claude", 0), tc.reason)
			l.told = nil
			l.Advance(tc.lasts - time.Second)
			if len(l.told) != 0 {
				t.Fatalf("told %v while the state still held", l.told)
			}
			l.Advance(time.Second)
			if !slices.Equal(l.told, []string{"s"}) {
				t.Errorf("told %v when the state ran out, want s once", l.told)
			}
			l.wants(Status{State: Offline, Agent: "claude"}, "once it ran out")
		})
	}
}

func TestForgetsOnlySessionsThatStayGone(t *testing.T) {
	t.Parallel()
	l := newLab(t)
	for _, id := range []string{"gone", "back"} {
		l.listened(of(id, "codex", 0), ReasonIdle)
	}
	l.Advance(workingGrace)
	l.listen(of("back", "", 0))
	waiting := l.Waiting()
	if waiting != 1 {
		t.Fatalf("%d timers waiting, want only the one for the session that stayed gone", waiting)
	}
	l.Advance(workingGrace)
	got := l.Of("gone")
	if got != (Status{State: Offline}) {
		t.Errorf("a session long gone is still remembered: %+v", got)
	}
	got = l.Of("back")
	if got != (Status{State: Listening, Agent: "codex"}) {
		t.Errorf("the session that came back: %+v", got)
	}
	waiting = l.Waiting()
	if waiting != 0 {
		t.Errorf("%d timers still waiting", waiting)
	}
}

func TestCloseStopsEveryTimerAndStartsNoMore(t *testing.T) {
	t.Parallel()
	l := newLab(t)
	l.listened(of("long gone", "claude", 0), ReasonTimeout)
	l.Advance(roundGap)
	l.listened(of("between rounds", "claude", 0), ReasonTimeout)
	l.turnStarted(of("in a turn", "claude", 0))
	waiting := l.Waiting()
	if waiting != 4 {
		t.Fatalf("%d timers waiting before Close, want one for each session and one for the turn", waiting)
	}

	l.Close()
	waiting = l.Waiting()
	if waiting != 0 {
		t.Fatalf("%d timers still waiting after Close", waiting)
	}
	l.told = nil
	l.Advance(2 * workingGrace)
	if len(l.told) != 0 {
		t.Errorf("told %v after Close", l.told)
	}
	got := l.Of("long gone")
	if got.Agent != "claude" {
		t.Errorf("a session was forgotten after Close: %+v", got)
	}

	l.listened(of("late", "claude", 0), ReasonComments)
	waiting = l.Waiting()
	if waiting != 0 {
		t.Errorf("a listener that stopped after Close started %d timers", waiting)
	}
	got = l.Of("late")
	if got.State != Working {
		t.Errorf("after Close a session's state = %s, want %s", got.State, Working)
	}
}

func TestATurnThatEndedStopsWorking(t *testing.T) {
	t.Parallel()
	l := newLab(t)
	l.listened(of("s", "claude", 0), ReasonComments)
	l.told = nil

	l.turnEnded(of("s", "", 0))

	l.wants(Status{State: Offline, Agent: "claude"}, "after the turn")
	if !slices.Equal(l.told, []string{"s"}) {
		t.Errorf("told %v, want one change for s", l.told)
	}
}

func TestTheEndOfATurnNobodyStartedChangesNothing(t *testing.T) {
	t.Parallel()
	l := newLab(t)
	l.listen(of("s", "claude", 0))
	l.told = nil

	l.turnEnded(of("s", "claude", 0))
	l.turnEnded(of("nobody", "", 0))

	l.wants(Status{State: Listening, Agent: "claude"}, "while someone listens")
	got := l.Of("nobody")
	if got.State != Offline {
		t.Errorf("an unknown session: %+v, want offline", got)
	}
	if len(l.told) != 0 {
		t.Errorf("told %v, want nothing", l.told)
	}
}

func TestATurnIsWorkingEvenWithAListenerWaiting(t *testing.T) {
	t.Parallel()
	l := newLab(t)
	l.listen(of("s", "claude", 0))
	l.told = nil

	l.turnStarted(of("s", "", 0))

	l.wants(Status{State: Working, Agent: "claude"}, "in the turn")
	if !slices.Equal(l.told, []string{"s"}) {
		t.Errorf("told %v, want s once", l.told)
	}
	l.turnEnded(of("s", "", 0))
	l.wants(Status{State: Listening, Agent: "claude"}, "back to the listener")
}

func TestANewListenerDoesNotEndTheTurn(t *testing.T) {
	t.Parallel()
	l := newLab(t)
	window := of("s", "codex", 7)
	l.turnStarted(window)

	l.listen(window)

	l.wants(Status{State: Working, Agent: "codex"}, "only a turn end ends a turn")
	if !l.InTurn(window) {
		t.Error("the turn is gone")
	}
	l.turnEnded(window)
	l.wants(Status{State: Listening, Agent: "codex"}, "once the turn ended")
	if l.InTurn(window) {
		t.Error("the turn is still there")
	}
}

func TestInTurnIsPerProcessAndRunsOutAfterTheGrace(t *testing.T) {
	t.Parallel()
	l := newLab(t)
	if l.InTurn(of("s", "", 100)) || l.InTurn(of("", "", 0)) {
		t.Error("an unknown session is in no turn")
	}
	l.turnStarted(of("s", "claude", 100))
	if !l.InTurn(of("s", "", 100)) || l.InTurn(of("s", "", 200)) || l.InTurn(of("s", "", 0)) {
		t.Error("only the process that started a turn is in it")
	}
	l.Advance(workingGrace)
	if l.InTurn(of("s", "", 100)) {
		t.Error("a turn whose end never came still counts after the grace")
	}
}

func TestChangedClosesWheneverAStatusMayHaveChanged(t *testing.T) {
	t.Parallel()
	l := newLab(t)
	window := of("s", "claude", 100)
	var listener *Listener
	for _, step := range []struct {
		name string
		do   func()
	}{
		{"a listener", func() { listener = l.listen(window) }},
		{"a turn started", func() { l.turnStarted(window) }},
		{"a turn ended", func() { l.turnEnded(window) }},
		{"the listener stopped", func() { l.Stopped("s", listener, ReasonIdle) }},
	} {
		changed := l.Changed()
		step.do()
		select {
		case <-changed:
		default:
			t.Errorf("%s did not wake the waiters", step.name)
		}
	}
}

func TestATurnBeforeAnyListenerIsWorkingWithItsAgent(t *testing.T) {
	t.Parallel()
	l := newLab(t)
	l.turnStarted(of("s", "pi", 0))
	l.wants(Status{State: Working, Agent: "pi"}, "in the turn")
	l.turnEnded(of("s", "pi", 0))
	l.wants(Status{State: Offline, Agent: "pi"}, "after the turn")
}

func TestATurnWhoseEndIsHeardFirstNeverShows(t *testing.T) {
	t.Parallel()
	l := newLab(t)
	window := of("s", "claude", 100)
	err := errors.Join(l.TurnEnded(window, "first"), l.TurnStarted(window, "first"))
	if err != nil {
		t.Fatal(err)
	}
	l.wants(Status{State: Offline, Agent: "claude"}, "a turn that is over")
	err = l.TurnStarted(window, "second")
	if err != nil {
		t.Fatal(err)
	}
	l.wants(Status{State: Working, Agent: "claude"}, "the next turn")
}

func TestASessionIsNotForgottenInTheMiddleOfATurn(t *testing.T) {
	t.Parallel()
	l := newLab(t)
	window := of("s", "claude", 7)
	l.listened(window, ReasonIdle)
	l.Advance(forgetAfter - time.Minute)

	l.turnStarted(window)
	l.Advance(2 * time.Minute)

	l.wants(Status{State: Working, Agent: "claude"}, "two minutes into the turn")
	l.procs.exit(7)
	l.wants(Status{State: Offline, Agent: "claude"}, "once the agent exited")
	l.Advance(forgetAfter)
	l.wants(Status{State: Offline}, "long after anyone used it")
}

func TestEachWindowsTurnEndsOnItsOwn(t *testing.T) {
	t.Parallel()
	l := newLab(t)
	first, second := of("s", "codex", 100), of("s", "codex", 200)
	l.listen(first)
	l.turnStarted(first)
	l.turnStarted(second)

	l.listen(first)

	working := Status{State: Working, Agent: "codex"}
	l.wants(working, "while both windows work")
	l.turnEnded(second)
	l.wants(working, "while window 100 works")
	l.turnEnded(first)
	l.wants(Status{State: Listening, Agent: "codex"}, "once both turns ended")
}

func TestATurnEndsWhenItsAgentExits(t *testing.T) {
	t.Parallel()
	window := of("s", "claude", 100)
	for name, start := range map[string]func(l *lab){
		"a typed prompt":       func(l *lab) { l.turnStarted(window) },
		"comments handed over": func(l *lab) { l.listened(window, ReasonComments) },
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			l := newLab(t)
			start(l)
			l.wants(Status{State: Working, Agent: "claude"}, "in the turn")
			l.told = nil

			l.procs.exit(100)

			l.wants(Status{State: Offline, Agent: "claude"}, "once the agent is gone")
			if !slices.Equal(l.told, []string{"s"}) {
				t.Errorf("told %v, want s once", l.told)
			}
		})
	}
}

func TestAnAgentThatExitsAfterItsTurnChangesNothing(t *testing.T) {
	t.Parallel()
	l := newLab(t)
	window := of("s", "claude", 100)
	l.turnStarted(window)
	l.listen(window)
	l.turnEnded(window)
	l.told = nil

	l.procs.exit(100)

	if len(l.told) != 0 {
		t.Errorf("told %v about a turn that had ended", l.told)
	}
}

func TestAnAgentExitingEndsOnlyItsOwnTurn(t *testing.T) {
	t.Parallel()
	l := newLab(t)
	l.turnStarted(of("s", "claude", 100))
	l.turnStarted(of("s", "claude", 200))

	l.procs.exit(100)

	l.wants(Status{State: Working, Agent: "claude"}, "while window 200 works")
}

func TestAnAskIsLeftWhenNobodyIsAroundToAnswerIt(t *testing.T) {
	t.Parallel()
	window := of("s", "claude", 100)
	for _, tc := range []struct {
		name  string
		end   func(l *lab)
		wants []string
	}{
		{"its turn never ended", func(l *lab) { l.Advance(workingGrace) }, []string{"ask"}},
		{"its turn still runs", func(l *lab) { l.Advance(workingGrace - time.Second) }, nil},
		{"its agent exited", func(l *lab) { l.procs.exit(100) }, []string{"ask"}},
		{"another window's agent exited", func(l *lab) {
			l.turnStarted(of("s", "claude", 200))
			l.procs.exit(200)
		}, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			l := newLab(t)
			listener := l.listen(window)
			l.Handed(window, Handover{ID: "h", Asks: []string{"ask"}})
			l.Stopped("s", listener, ReasonComments)
			err := l.Confirmed("h")
			if err != nil {
				t.Fatal(err)
			}
			tc.end(l)
			if !slices.Equal(l.left, tc.wants) {
				t.Errorf("left %v, want %v", l.left, tc.wants)
			}
		})
	}
}

func TestUntilGoneHearsAProcessExitUnlessUnwatched(t *testing.T) {
	t.Parallel()
	for _, unwatched := range []bool{false, true} {
		agent := exec.Command("sleep", "30")
		err := agent.Start()
		if err != nil {
			t.Fatal(err)
		}
		heard := make(chan struct{}, 1)
		unwatch := untilGone(agent.Process.Pid, func() { heard <- struct{}{} })
		if unwatched {
			unwatch()
		}
		err = agent.Process.Kill()
		if err != nil {
			t.Fatal(err)
		}
		err = agent.Wait()
		_, wasKilled := errors.AsType[*exec.ExitError](err)
		if !wasKilled {
			t.Fatalf("reap the killed process: %v", err)
		}
		select {
		case <-heard:
			if unwatched {
				t.Error("heard an exit after unwatching")
			}
		case <-time.After(3 * time.Second):
			if !unwatched {
				t.Error("never heard the process exit")
			}
		}
		unwatch()
	}
}
