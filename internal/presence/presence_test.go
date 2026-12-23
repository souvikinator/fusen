package presence

import (
	"errors"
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

func (c *clock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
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

func newTracker(onChange func(session string)) (*Tracker, *clock) {
	tracker, c, _ := newTrackerWithProcesses(onChange)
	return tracker, c
}

func newTrackerWithProcesses(onChange func(session string)) (*Tracker, *clock, *processes) {
	c := &clock{now: time.Date(2026, 11, 14, 12, 0, 0, 0, time.UTC)}
	procs := &processes{watchers: map[int][]func(){}}
	tracker := New(onChange)
	tracker.now, tracker.after, tracker.untilGone = c.Now, c.After, procs.untilGone
	return tracker, c, procs
}

func TestPresence(t *testing.T) {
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
			tracker, c := newTracker(func(string) {})
			tracker.Attach("s", "claude")
			tracker.Detach("s", tc.reason, 0)
			c.Advance(tc.after)
			got := tracker.Of("s")
			if got.State != tc.want {
				t.Errorf("state = %s, want %s", got.State, tc.want)
			}
		})
	}
}

func TestAttachedListenerIsListeningAndKeepsItsAgent(t *testing.T) {
	t.Parallel()
	tracker, _ := newTracker(func(string) {})
	got := tracker.Of("")
	if got.State != Offline {
		t.Fatalf("no session: %+v", got)
	}
	tracker.Attach("s", "codex")
	tracker.Detach("s", ReasonTimeout, 0)
	tracker.Attach("s", "")
	got = tracker.Of("s")
	if got.State != Listening || got.Agent != "codex" {
		t.Fatalf("got %+v", got)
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
			told := 0
			tracker, c := newTracker(func(string) { told++ })
			tracker.Attach("s", "claude")
			tracker.Detach("s", tc.reason, 0)
			before := told
			c.Advance(tc.lasts - time.Second)
			if told != before {
				t.Fatalf("told %d times while the state still held", told-before)
			}
			c.Advance(time.Second)
			if told != before+1 {
				t.Errorf("told %d times when the state ran out, want once", told-before)
			}
			got := tracker.Of("s")
			if got.State != Offline {
				t.Errorf("state = %s, want %s", got.State, Offline)
			}
		})
	}
}

func TestForgetsOnlySessionsThatStayGone(t *testing.T) {
	t.Parallel()
	tracker, c := newTracker(func(string) {})
	for _, session := range []string{"gone", "back"} {
		tracker.Attach(session, "codex")
		tracker.Detach(session, ReasonIdle, 0)
	}
	c.Advance(workingGrace)
	tracker.Attach("back", "")
	waiting := c.Waiting()
	if waiting != 1 {
		t.Fatalf("%d timers waiting, want only the one for the session that stayed gone", waiting)
	}
	c.Advance(workingGrace)
	got := tracker.Of("gone")
	if got != (Status{State: Offline}) {
		t.Errorf("a session long gone is still remembered: %+v", got)
	}
	got = tracker.Of("back")
	if got.State != Listening || got.Agent != "codex" {
		t.Errorf("the session that came back: %+v", got)
	}
	waiting = c.Waiting()
	if waiting != 0 {
		t.Errorf("%d timers still waiting", waiting)
	}
}

func TestCloseStopsEveryTimerAndStartsNoMore(t *testing.T) {
	t.Parallel()
	told := 0
	tracker, c := newTracker(func(string) { told++ })
	tracker.Attach("long gone", "claude")
	tracker.Detach("long gone", ReasonTimeout, 0)
	c.Advance(roundGap)
	tracker.Attach("between rounds", "claude")
	tracker.Detach("between rounds", ReasonTimeout, 0)
	waiting := c.Waiting()
	if waiting != 2 {
		t.Fatalf("%d timers waiting before Close, want one for each session", waiting)
	}

	tracker.Close()
	waiting = c.Waiting()
	if waiting != 0 {
		t.Fatalf("%d timers still waiting after Close", waiting)
	}
	before := told
	c.Advance(2 * workingGrace)
	if told != before {
		t.Errorf("told %d times after Close", told-before)
	}
	got := tracker.Of("long gone")
	if got.Agent != "claude" {
		t.Errorf("a session was forgotten after Close: %+v", got)
	}

	tracker.Attach("late", "claude")
	tracker.Detach("late", ReasonComments, 0)
	waiting = c.Waiting()
	if waiting != 0 {
		t.Errorf("a listener that stopped after Close started %d timers", waiting)
	}
	got = tracker.Of("late")
	if got.State != Working {
		t.Errorf("after Close a session's state = %s, want %s", got.State, Working)
	}
}

func TestATurnThatEndedStopsWorking(t *testing.T) {
	t.Parallel()
	var told []string
	tracker, _ := newTracker(func(session string) { told = append(told, session) })
	tracker.Attach("s", "claude")
	tracker.Detach("s", ReasonComments, 0)
	told = nil

	tracker.TurnEnded("s", 0)

	got := tracker.Of("s")
	if got.State != Offline || got.Agent != "claude" {
		t.Errorf("got %+v, want offline", got)
	}
	if len(told) != 1 || told[0] != "s" {
		t.Errorf("told %v, want one change for s", told)
	}
}

func TestATurnThatEndedChangesNothingWhileSomeoneListens(t *testing.T) {
	t.Parallel()
	told := 0
	tracker, _ := newTracker(func(string) { told++ })
	tracker.Attach("s", "claude")
	told = 0

	tracker.TurnEnded("s", 0)

	got := tracker.Of("s")
	if got.State != Listening {
		t.Errorf("got %+v, want listening", got)
	}
	if told != 0 {
		t.Errorf("told %d times, want none", told)
	}
}

func TestATurnThatEndedChangesNothingForAnUnknownSession(t *testing.T) {
	t.Parallel()
	told := 0
	tracker, _ := newTracker(func(string) { told++ })

	tracker.TurnEnded("nobody", 0)

	got := tracker.Of("nobody")
	if got.State != Offline {
		t.Errorf("got %+v, want offline", got)
	}
	if told != 0 {
		t.Errorf("told %d times, want none", told)
	}
}

func TestATurnTheAgentStartedIsWorkingEvenWithAListenerWaiting(t *testing.T) {
	t.Parallel()
	told := 0
	tracker, _ := newTracker(func(string) { told++ })
	tracker.Attach("s", "claude")
	told = 0

	tracker.TurnStarted("s", "", 0)

	got := tracker.Of("s")
	if got.State != Working || got.Agent != "claude" {
		t.Errorf("got %+v, want claude working", got)
	}
	if told != 1 {
		t.Errorf("told %d times, want once", told)
	}
}

func TestATurnEndsBackToTheListenerStillWaiting(t *testing.T) {
	t.Parallel()
	tracker, _ := newTracker(func(string) {})
	tracker.Attach("s", "opencode")
	tracker.TurnStarted("s", "opencode", 0)

	tracker.TurnEnded("s", 0)

	got := tracker.Of("s")
	if got.State != Listening {
		t.Errorf("got %+v, want listening", got)
	}
}

func TestANewListenerDoesNotEndTheTurn(t *testing.T) {
	t.Parallel()
	tracker, _ := newTracker(func(string) {})
	tracker.TurnStarted("s", "codex", 7)

	tracker.Attach("s", "codex")

	got := tracker.Of("s")
	if got.State != Working || !tracker.InTurn("s", 7) {
		t.Errorf("got %+v, want working: only a turn end ends a turn", got)
	}
	tracker.TurnEnded("s", 7)
	got = tracker.Of("s")
	if got.State != Listening || tracker.InTurn("s", 7) {
		t.Errorf("got %+v, want listening once the turn ended", got)
	}
}

func TestInTurnIsPerOwnerAndRunsOutAfterTheGrace(t *testing.T) {
	t.Parallel()
	tracker, c := newTracker(func(string) {})
	if tracker.InTurn("s", 100) || tracker.InTurn("", 0) {
		t.Error("an unknown session is in no turn")
	}
	tracker.TurnStarted("s", "claude", 100)
	if !tracker.InTurn("s", 100) || tracker.InTurn("s", 200) || tracker.InTurn("s", 0) {
		t.Error("only the owner that started a turn is in it")
	}
	c.Advance(workingGrace)
	if tracker.InTurn("s", 100) {
		t.Error("a turn whose end never came still counts after the grace")
	}
}

func TestChangedClosesWheneverPresenceMayHaveChanged(t *testing.T) {
	t.Parallel()
	tracker, _ := newTracker(func(string) {})
	cases := map[string]func(){
		"attach":       func() { tracker.Attach("s", "claude") },
		"turn started": func() { tracker.TurnStarted("s", "claude", 100) },
		"turn ended":   func() { tracker.TurnEnded("s", 100) },
		"detach":       func() { tracker.Detach("s", ReasonIdle, 100) },
	}
	for _, name := range []string{"attach", "turn started", "turn ended", "detach"} {
		changed := tracker.Changed()
		cases[name]()
		select {
		case <-changed:
		default:
			t.Errorf("%s did not wake the waiters", name)
		}
	}
}

func TestATurnBeforeAnyListenerIsWorkingWithItsAgent(t *testing.T) {
	t.Parallel()
	tracker, _ := newTracker(func(string) {})

	tracker.TurnStarted("s", "pi", 0)

	got := tracker.Of("s")
	if got.State != Working || got.Agent != "pi" {
		t.Errorf("got %+v, want pi working", got)
	}
	tracker.TurnEnded("s", 0)
	got = tracker.Of("s")
	if got.State != Offline {
		t.Errorf("after the turn, got %+v, want offline", got)
	}
}

func TestATurnThatNeverEndsStopsWorkingAfterTheGrace(t *testing.T) {
	t.Parallel()
	told := 0
	tracker, c := newTracker(func(string) { told++ })
	tracker.TurnStarted("s", "claude", 0)
	told = 0

	c.Advance(workingGrace)

	got := tracker.Of("s")
	if got.State != Offline {
		t.Errorf("got %+v, want offline", got)
	}
	if told == 0 {
		t.Error("the page was never told the turn ran out")
	}
}

func TestASessionIsNotForgottenInTheMiddleOfATurn(t *testing.T) {
	t.Parallel()
	tracker, c, procs := newTrackerWithProcesses(func(string) {})
	var gone []int
	tracker.WhenOwnerGone(func(_ string, owner int) { gone = append(gone, owner) })
	tracker.Attach("s", "claude")
	tracker.Detach("s", ReasonIdle, 7)
	c.Advance(forgetAfter - time.Minute)

	tracker.TurnStarted("s", "claude", 7)
	c.Advance(2 * time.Minute)

	got := tracker.Of("s")
	if got.State != Working || !tracker.InTurn("s", 7) {
		t.Errorf("two minutes into the turn: %+v, in turn %v", got, tracker.InTurn("s", 7))
	}
	procs.exit(7)
	if !slices.Equal(gone, []int{7}) {
		t.Errorf("told of these agents exiting in a turn: %v, want 7", gone)
	}
	c.Advance(forgetAfter)
	if tracker.Of("s").Agent != "" {
		t.Errorf("a session nobody used since is still remembered: %+v", tracker.Of("s"))
	}
}

func TestATurnWithoutASessionIsIgnored(t *testing.T) {
	t.Parallel()
	told := 0
	tracker, _ := newTracker(func(string) { told++ })

	tracker.TurnStarted("", "claude", 0)

	if told != 0 {
		t.Errorf("told %d times, want none", told)
	}
}

func TestAnotherWindowListeningDoesNotEndThisWindowsTurn(t *testing.T) {
	t.Parallel()
	tracker, _ := newTracker(func(string) {})
	tracker.Attach("s", "claude")
	tracker.TurnStarted("s", "claude", 200)

	tracker.Attach("s", "claude")

	got := tracker.Of("s")
	if got.State != Working {
		t.Errorf("got %+v, want working: window 200 is still in its turn", got)
	}
	tracker.TurnEnded("s", 200)
	got = tracker.Of("s")
	if got.State != Listening {
		t.Errorf("after window 200's turn, got %+v, want listening", got)
	}
}

func TestEachWindowsTurnEndsOnItsOwn(t *testing.T) {
	t.Parallel()
	tracker, _ := newTracker(func(string) {})
	tracker.Attach("s", "codex")
	tracker.TurnStarted("s", "codex", 100)
	tracker.TurnStarted("s", "codex", 200)

	tracker.Attach("s", "codex")

	got := tracker.Of("s")
	if got.State != Working {
		t.Errorf("got %+v, want working while both windows work", got)
	}
	tracker.TurnEnded("s", 200)
	got = tracker.Of("s")
	if got.State != Working {
		t.Errorf("got %+v, want working while window 100 works", got)
	}
	tracker.TurnEnded("s", 100)
	got = tracker.Of("s")
	if got.State != Listening {
		t.Errorf("got %+v, want listening once both turns ended", got)
	}
}

func TestATurnEndsWhenItsAgentExits(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name  string
		start func(tracker *Tracker)
	}{
		{"a typed prompt", func(tracker *Tracker) { tracker.TurnStarted("s", "claude", 100) }},
		{"comments handed over", func(tracker *Tracker) {
			tracker.Attach("s", "claude")
			tracker.Detach("s", ReasonComments, 100)
		}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			told := 0
			tracker, _, procs := newTrackerWithProcesses(func(string) { told++ })
			tc.start(tracker)
			got := tracker.Of("s")
			if got.State != Working {
				t.Fatalf("got %+v, want working", got)
			}
			told = 0

			procs.exit(100)

			got = tracker.Of("s")
			if got.State != Offline || got.Agent != "claude" {
				t.Errorf("got %+v, want offline once the agent is gone", got)
			}
			if told != 1 {
				t.Errorf("told %d times, want once", told)
			}
		})
	}
}

func TestAnAgentThatExitsAfterItsTurnChangesNothing(t *testing.T) {
	t.Parallel()
	told := 0
	tracker, _, procs := newTrackerWithProcesses(func(string) { told++ })
	tracker.TurnStarted("s", "claude", 100)
	tracker.Attach("s", "claude")
	tracker.TurnEnded("s", 100)
	told = 0

	procs.exit(100)

	if told != 0 {
		t.Errorf("told %d times about a turn that had ended, want none", told)
	}
}

func TestAnAgentExitingEndsOnlyItsOwnTurn(t *testing.T) {
	t.Parallel()
	tracker, _, procs := newTrackerWithProcesses(func(string) {})
	tracker.TurnStarted("s", "claude", 100)
	tracker.TurnStarted("s", "claude", 200)

	procs.exit(100)

	got := tracker.Of("s")
	if got.State != Working {
		t.Errorf("got %+v, want working while window 200 works", got)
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

func TestTheOwnerGoneCallbackHearsOnlyOfAProcessThatExitsInATurn(t *testing.T) {
	t.Parallel()
	type gone struct {
		session string
		owner   int
	}
	var heard []gone
	tracker, _, procs := newTrackerWithProcesses(func(string) {})
	tracker.WhenOwnerGone(func(session string, owner int) { heard = append(heard, gone{session, owner}) })
	tracker.TurnStarted("s", "claude", 100)
	tracker.TurnStarted("t", "claude", 200)
	tracker.TurnEnded("t", 200)

	procs.exit(100)
	procs.exit(200)

	if len(heard) != 1 || heard[0] != (gone{"s", 100}) {
		t.Errorf("heard %+v, want only session s's process 100", heard)
	}
}
