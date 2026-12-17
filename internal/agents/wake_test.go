package agents

import (
	"context"
	"errors"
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
