package presence

import (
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

func newTracker(onChange func(session string)) (*Tracker, *clock) {
	c := &clock{now: time.Date(2026, 11, 14, 12, 0, 0, 0, time.UTC)}
	tracker := New(onChange)
	tracker.now, tracker.after = c.Now, c.After
	return tracker, c
}

func TestPresence(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name   string
		mode   Mode
		reason Reason
		after  time.Duration
		want   State
	}{
		{"between long-poll rounds", ModeWake, ReasonTimeout, 5 * time.Second, Listening},
		{"a round that never came back", ModeWake, ReasonTimeout, 20 * time.Second, Offline},
		{"handed comments over", ModeWake, ReasonComments, time.Minute, Working},
		{"handed comments over long ago", ModeWake, ReasonComments, 3 * time.Hour, Offline},
		{"a holding agent left mid-review", ModeHold, ReasonGone, time.Minute, Working},
		{"a waking agent's listener went away", ModeWake, ReasonGone, time.Second, Offline},
		{"nothing left to review", ModeWake, ReasonIdle, time.Second, Offline},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			tracker, c := newTracker(func(string) {})
			tracker.Attach("s", tc.mode, "claude")
			tracker.Detach("s", tc.reason)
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
	tracker.Attach("s", ModeHold, "codex")
	tracker.Detach("s", ReasonTimeout)
	tracker.Attach("s", ModeHold, "")
	got = tracker.Of("s")
	if got.State != Listening || got.Agent != "codex" || got.Mode != ModeHold {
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
			tracker.Attach("s", ModeWake, "claude")
			tracker.Detach("s", tc.reason)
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
		tracker.Attach(session, ModeHold, "codex")
		tracker.Detach(session, ReasonIdle)
	}
	c.Advance(workingGrace)
	tracker.Attach("back", ModeHold, "")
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
	tracker.Attach("long gone", ModeWake, "claude")
	tracker.Detach("long gone", ReasonTimeout)
	c.Advance(roundGap)
	tracker.Attach("between rounds", ModeWake, "claude")
	tracker.Detach("between rounds", ReasonTimeout)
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

	tracker.Attach("late", ModeWake, "claude")
	tracker.Detach("late", ReasonComments)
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
	tracker.Attach("s", ModeWake, "claude")
	tracker.Detach("s", ReasonComments)
	told = nil

	tracker.TurnEnded("s")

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
	tracker.Attach("s", ModeWake, "claude")
	told = 0

	tracker.TurnEnded("s")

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

	tracker.TurnEnded("nobody")

	got := tracker.Of("nobody")
	if got.State != Offline {
		t.Errorf("got %+v, want offline", got)
	}
	if told != 0 {
		t.Errorf("told %d times, want none", told)
	}
}
