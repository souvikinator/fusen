package agents

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/souvikinator/fusen/internal/agents/codexapp"
	"github.com/souvikinator/fusen/internal/agents/codexapp/codexapptest"
)

const thread = "01a27663-d461-7722-881e-3e12b839c025"

func codexWakerFor(t *testing.T) (codexWaker, *codexapptest.Daemon) {
	t.Helper()
	daemon := codexapptest.StartForTest(t)
	getenv := func(name string) string { return map[string]string{"CODEX_HOME": daemon.Home}[name] }
	in := &InstallContext{Home: t.TempDir(), Getenv: getenv, Version: "test"}
	waker, ok := codex.Waker(in).(codexWaker)
	if !ok {
		t.Fatal("codex has no waker")
	}
	waker.busyGrace = time.Second
	return waker, daemon
}

func TestCodexWakesAnIdleSession(t *testing.T) {
	t.Parallel()
	waker, daemon := codexWakerFor(t)
	daemon.Set(thread, codexapp.Idle)
	ctx := context.Background()
	err := waker.Reaches(ctx, thread)
	if err != nil {
		t.Fatalf("an open session must be reachable: %v", err)
	}
	err = waker.Wake(ctx, thread, "Make the chip green")
	turns := daemon.Turns()
	if err != nil || len(turns) != 1 || turns[0] != (codexapptest.Turn{Thread: thread, Text: "Make the chip green"}) {
		t.Fatalf("wake: %v, turns %+v", err, turns)
	}
}

func TestCodexWaitsForTheTurnThatIsEnding(t *testing.T) {
	t.Parallel()
	waker, daemon := codexWakerFor(t)
	daemon.Set(thread, codexapp.Active)
	time.AfterFunc(300*time.Millisecond, func() { daemon.Set(thread, codexapp.Idle) })
	err := waker.Wake(context.Background(), thread, "hello")
	if err != nil || len(daemon.Turns()) != 1 {
		t.Fatalf("a turn that ends within the grace must be waited for: %v, %+v", err, daemon.Turns())
	}
}

func TestCodexNeverCutsARunningTurnShort(t *testing.T) {
	t.Parallel()
	waker, daemon := codexWakerFor(t)
	daemon.Set(thread, codexapp.Active)
	err := waker.Wake(context.Background(), thread, "hello")
	if !errors.Is(err, ErrSessionBusy) || len(daemon.Turns()) != 0 {
		t.Fatalf("a busy session: %v, turns %+v", err, daemon.Turns())
	}
}

func TestCodexSeesClosedSessionsAndAMissingDaemon(t *testing.T) {
	t.Parallel()
	waker, daemon := codexWakerFor(t)
	daemon.Set(thread, codexapp.NotLoaded)
	ctx := context.Background()
	if !errors.Is(waker.Reaches(ctx, thread), ErrSessionClosed) || !errors.Is(waker.Wake(ctx, thread, "x"), ErrSessionClosed) {
		t.Error("a session that isn't loaded is closed")
	}
	if waker.Reaches(ctx, "not-a-thread") == nil {
		t.Error("a thread the daemon doesn't know isn't reachable")
	}
	waker.home = t.TempDir()
	if waker.Reaches(ctx, thread) == nil {
		t.Error("without a daemon nothing is reachable")
	}
}

func TestCodexWatchSeesEachChangeUntilTheSessionCloses(t *testing.T) {
	t.Parallel()
	waker, daemon := codexWakerFor(t)
	daemon.Set(thread, codexapp.Active)
	resumed := []string{codexapp.NotLoaded, codexapp.Idle} // a Codex window resuming the session
	next := [][]string{{codexapp.Idle}, {"systemError"}, {codexapp.Active}, resumed, {codexapp.NotLoaded}}
	var seen []SessionState
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	err := waker.Watch(ctx, thread, func(state SessionState) bool {
		seen = append(seen, state)
		if len(next) > 0 {
			go func(states []string) {
				for _, state := range states {
					daemon.Set(thread, state)
				}
			}(next[0])
			next = next[1:]
		}
		return true
	})
	want := []SessionState{SessionRunning, SessionIdle, SessionIdle, SessionRunning, SessionIdle, SessionClosed}
	if err != nil || !slices.Equal(seen, want) {
		t.Fatalf("watch: %v, saw %v, want %v", err, seen, want)
	}
}

func TestCodexWakesASessionWhoseLastTurnFailed(t *testing.T) {
	t.Parallel()
	waker, daemon := codexWakerFor(t)
	daemon.Set(thread, "systemError")
	err := waker.Wake(context.Background(), thread, "hello")
	if err != nil || len(daemon.Turns()) != 1 {
		t.Fatalf("a failed turn leaves the session open for the next one: %v, %+v", err, daemon.Turns())
	}
}

func TestCodexHealthSaysWhetherItsHooksAreTrusted(t *testing.T) {
	t.Parallel()
	ours := func(status string, enabled bool) codexapp.Hook {
		return codexapp.Hook{Command: "/opt/bin/fusen hook turn-ended --agent codex", TrustStatus: status, Enabled: enabled}
	}
	theirs := codexapp.Hook{Command: "say done", TrustStatus: "untrusted", Enabled: true}
	cases := []struct {
		name  string
		hooks []codexapp.Hook
		ok    bool
		says  string
	}{
		{"trusted", []codexapp.Hook{ours("trusted", true), theirs}, true, "hooks are trusted"},
		{"managed", []codexapp.Hook{ours("managed", true)}, true, "hooks are trusted"},
		{"never trusted", []codexapp.Hook{ours("trusted", true), ours("untrusted", true)}, false, "aren't trusted"},
		{"changed since", []codexapp.Hook{ours("modified", true)}, false, "aren't trusted"},
		{"switched off", []codexapp.Hook{ours("trusted", false)}, false, "switched off"},
		{"none of fusen's", []codexapp.Hook{theirs}, false, ""},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()
			daemon := codexapptest.StartForTest(t)
			daemon.Hooks(c.hooks...)

			got := codexWaker{home: daemon.Home}.hookHealth(context.Background())

			if c.says == "" {
				if len(got) != 0 {
					t.Errorf("health = %+v, want none", got)
				}
				return
			}
			if len(got) != 1 || got[0].OK != c.ok || !strings.Contains(got[0].What, c.says) {
				t.Errorf("health = %+v", got)
			}
		})
	}
}

func TestCodexHealthSaysWhenItCannotAskAboutTheHooks(t *testing.T) {
	t.Parallel()
	got := codexWaker{home: t.TempDir()}.hookHealth(context.Background())
	if len(got) != 1 || got[0].OK || !strings.Contains(got[0].What, "couldn't ask") {
		t.Errorf("health = %+v", got)
	}
}
