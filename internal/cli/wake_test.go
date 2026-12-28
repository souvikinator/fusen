package cli

import (
	"context"
	"errors"
	"net/http"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/souvikinator/fusen/internal/agents"
	"github.com/souvikinator/fusen/internal/agents/codexapp"
	"github.com/souvikinator/fusen/internal/agents/codexapp/codexapptest"
	"github.com/souvikinator/fusen/internal/handoff"
	"github.com/souvikinator/fusen/internal/store"
)

const codexThread = "01a27663-d461-7722-881e-3e12b839c025"

func codexWorld(t *testing.T) (*world, *codexapptest.Daemon) {
	t.Helper()
	w := newWorld(t)
	daemon := codexapptest.StartForTest(t)
	w.vars["CODEX_HOME"] = daemon.Home
	return w, daemon
}

// backgroundListen runs Codex's `hook listen`, which leaves background-listen running, and returns
// what the background listener ended with.
func (w *world) backgroundListen() <-chan ran {
	w.t.Helper()
	listened := w.hook("listen", codexThread, "--agent", "codex")
	if listened.code != 0 || listened.out != "" || listened.errOut != "" {
		w.t.Fatalf("listen: %+v", listened)
	}
	return w.detached
}

func TestListenForCodexLeavesABackgroundListenerAndMarksNoTurnItself(t *testing.T) {
	t.Parallel()
	w, daemon := codexWorld(t)
	w.vars["CODEX_SESSION_ID"] = codexThread
	id := w.openPage("detach.html", "<p>x</p>")
	daemon.Set(codexThread, codexapp.NotLoaded) // the listen hook must not probe it: the listener does

	listened := w.hook("listen", codexThread, "--agent", "codex", "--owner", "4242")

	if listened.code != 0 || listened.out != "" || listened.errOut != "" {
		t.Fatalf("listen: %+v", listened)
	}
	listener := receive(t, w.detached)
	want := []string{"hook", "background-listen", "--agent", "codex", "--session", codexThread, "--owner", "4242"}
	if !slices.Equal(listener.args, want) {
		t.Errorf("detached %v, want %v", listener.args, want)
	}
	state := w.agentState(id)
	if state == "working" {
		t.Errorf("listen marked a turn itself: the page says %q", state)
	}
}

func TestListenForAnAgentFusenCannotWakeIsAUsageError(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	for _, c := range []struct{ agent, session string }{{"someone-new", "s1"}, {"codex", ""}} {
		got := w.hook("listen", c.session, "--agent", c.agent)
		if !strings.Contains(got.errOut, "can't wake") {
			t.Errorf("%+v: %+v", c, got)
		}
	}
	select {
	case detached := <-w.detached:
		t.Errorf("a listener was detached: %+v", detached)
	default:
	}
}

func TestAnIdleCodexSessionIsWokenFromOutside(t *testing.T) {
	t.Parallel()
	w, daemon := codexWorld(t)
	w.vars["CODEX_SESSION_ID"] = codexThread
	id := w.openPage("wake.html", "<h1>Pricing</h1>")
	daemon.Set(codexThread, codexapp.Idle)
	listener := w.backgroundListen()
	waitForState(t, w, id, "listening")

	w.comment(id, "Make the chip green", nil)
	select {
	case <-daemon.Turned():
	case <-time.After(15 * time.Second):
		t.Fatal("the listener never started a turn")
	}
	turns := daemon.Turns()
	if len(turns) != 1 || turns[0].Thread != codexThread || !strings.Contains(turns[0].Text, "Make the chip green") {
		t.Fatalf("turns: %+v", turns)
	}
	ended := receive(t, listener)
	if ended.code != 0 || ended.errOut != "" {
		t.Fatalf("background-listen: %+v", ended)
	}
	var view struct{ Threads []store.Thread }
	w.api(http.MethodGet, "/api/pages/"+id, nil, &view)
	if len(view.Threads) != 1 || view.Threads[0].Status != store.CommentDelivered {
		t.Errorf("the comment must count as delivered once the turn started: %+v", view.Threads)
	}
}

func TestTheBackgroundListenerReportsTheTurnsTheDaemonShows(t *testing.T) {
	t.Parallel()
	w, daemon := codexWorld(t)
	w.vars["CODEX_SESSION_ID"] = codexThread
	id := w.openPage("esc.html", "<h1>Pricing</h1>")
	daemon.Set(codexThread, codexapp.Idle)
	w.backgroundListen()
	waitForState(t, w, id, "listening") // an idle first state reports no turn

	daemon.Set(codexThread, codexapp.Active)
	waitForState(t, w, id, "working")
	daemon.Set(codexThread, codexapp.Idle) // cut short: Codex runs no hook for that

	waitForState(t, w, id, "listening")
}

func TestTheBackgroundListenerReportsATurnAlreadyRunningWhenItStarts(t *testing.T) {
	t.Parallel()
	w, daemon := codexWorld(t)
	w.vars["CODEX_SESSION_ID"] = codexThread
	id := w.openPage("running.html", "<h1>Pricing</h1>")
	daemon.Set(codexThread, codexapp.Active)
	w.backgroundListen()

	waitForState(t, w, id, "working")
}

func TestTheBackgroundListenerHandsCommentsOverOnlyAfterTheTurnEnded(t *testing.T) {
	t.Parallel()
	w, daemon := codexWorld(t)
	w.vars["CODEX_SESSION_ID"] = codexThread
	id := w.openPage("later.html", "<h1>Pricing</h1>")
	daemon.Set(codexThread, codexapp.Active)
	w.backgroundListen()
	waitForState(t, w, id, "working")
	w.comment(id, "Shorter title", nil)
	select {
	case <-daemon.Turned():
		t.Fatal("the listener woke the session in the middle of its turn")
	default:
	}

	daemon.Set(codexThread, codexapp.Idle)

	select {
	case <-daemon.Turned():
	case <-time.After(15 * time.Second):
		t.Fatal("the listener never woke the session after its turn")
	}
	turns := daemon.Turns()
	if len(turns) != 1 || !strings.Contains(turns[0].Text, "Shorter title") {
		t.Fatalf("turns: %+v", turns)
	}
}

func TestTheBackgroundListenerLeavesWhenCodexQuitsMidTurn(t *testing.T) {
	t.Parallel()
	w, daemon := codexWorld(t)
	w.vars["CODEX_SESSION_ID"] = codexThread
	id := w.openPage("quit.html", "<h1>Pricing</h1>")
	daemon.Set(codexThread, codexapp.Active)
	listener := w.backgroundListen()
	waitForState(t, w, id, "working")

	daemon.Set(codexThread, codexapp.NotLoaded)

	ended := receive(t, listener)
	if ended.code != 0 || ended.errOut != "" {
		t.Fatalf("the listener must leave quietly once the session closes: %+v", ended)
	}
	waitForState(t, w, id, "offline") // the turn was reported over, and nobody listens
}

func TestTheBackgroundListenerLeavesQuietlyWhenTheSessionCannotBeReached(t *testing.T) {
	t.Parallel()
	w, daemon := codexWorld(t)
	w.vars["CODEX_SESSION_ID"] = codexThread
	id := w.openPage("unreachable.html", "<p>x</p>")
	w.comment(id, "make it blue", nil)
	daemon.Set(codexThread, codexapp.NotLoaded)

	got := w.hook("background-listen", codexThread, "--agent", "codex")

	if got.code != 0 || got.out != "" || got.errOut != "" {
		t.Errorf("a listener with nothing to follow or wake must leave quietly: %+v", got)
	}
	delivered, _ := w.handed(id)
	if delivered {
		t.Error("the listener took comments it couldn't hand over")
	}
	state := w.agentState(id)
	if state != "offline" {
		t.Errorf("the listener marked something: the page says %q", state)
	}
}

func TestTheBackgroundListenerEndsWithAnErrorWhenItCannotReportATurn(t *testing.T) {
	t.Parallel()
	w, daemon := codexWorld(t)
	w.vars["CODEX_SESSION_ID"] = codexThread
	w.openPage("refused.html", "<p>x</p>")
	err := os.WriteFile(w.cfg.KeyFile(), []byte("not the key"), 0o600)
	if err != nil {
		t.Fatal(err)
	}
	daemon.Set(codexThread, codexapp.Active)

	got := receive(t, w.hookAsync("background-listen", codexThread, "--agent", "codex"))

	if !strings.Contains(got.errOut, "follow the session") || !strings.Contains(got.errOut, "report turn-started") {
		t.Errorf("a failing report must end the listener with its error: %+v", got)
	}
}

type runningWaker struct{ agents.Waker }

func (runningWaker) Watch(_ context.Context, _ string, seen func(agents.SessionState) bool) error {
	seen(agents.SessionRunning)
	return nil
}

func TestATurnThatCouldNotBeReportedDoesNotCountAsReported(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	a := &app{cfg: w.cfg, client: w.client}
	query := handoff.Query{Session: codexThread, Agent: "codex"}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	reported := make(chan struct{})

	err := followSession(ctx, a, runningWaker{}, query, reported)

	if !errors.Is(err, context.Canceled) {
		t.Fatalf("got %v, want the report's own error", err)
	}
	select {
	case <-reported:
		t.Error("the listener would ask for comments, and that error could hide this one")
	default:
	}
}

func TestInstallSaysHowCommentsReachAnIdleCodexSession(t *testing.T) {
	t.Parallel()
	w, _ := codexWorld(t)
	installed := w.run("", "install", "codex")
	if installed.code != 0 || !strings.Contains(installed.out, "comments start a turn through Codex's app-server daemon") {
		t.Fatalf("install codex: %+v", installed)
	}
}

func waitForState(t *testing.T, w *world, pageID, want string) {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for {
		var view struct{ Agent struct{ State string } }
		w.api(http.MethodGet, "/api/pages/"+pageID, nil, &view)
		if view.Agent.State == want {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("agent state %q, want %q", view.Agent.State, want)
		}
		time.Sleep(100 * time.Millisecond)
	}
}

// busyOnceWaker is a session that is in a turn when first woken, as the daemon says it is a moment
// before the watch tells fusen. It says what it was woken with only once fusen knows of that turn,
// so a test can end the turn knowing its start has landed.
type busyOnceWaker struct {
	agents.Waker

	w      *world
	woken  chan string
	called int
}

func (b *busyOnceWaker) Wake(ctx context.Context, _, text string) error {
	b.called++
	if b.called > 1 {
		b.woken <- text
		return nil
	}
	err := b.w.client.Do(ctx, http.MethodPost, "/api/turn-started?session="+codexThread, struct{}{}, nil)
	b.woken <- text
	if err != nil {
		return err
	}
	return agents.ErrSessionBusy
}

func TestTheBackgroundListenerStaysWhenTheSessionIsBusyAndRelaysAfterTheTurn(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	w.vars["CODEX_SESSION_ID"] = codexThread
	id := w.openPage("busy.html", "<h1>Pricing</h1>")
	w.comment(id, "Shorter title", nil)
	waker := &busyOnceWaker{w: w, woken: make(chan string, 2)}
	a := &app{cfg: w.cfg, client: w.client}
	query := handoff.Query{Session: codexThread, Agent: "codex"}
	relayed := make(chan error, 1)
	go func() { relayed <- relayComments(context.Background(), a, waker, query, time.Minute) }()

	first := <-waker.woken
	select {
	case <-waker.woken:
		t.Fatal("the comments were handed over again in the middle of the turn")
	case err := <-relayed:
		t.Fatalf("the listener left after a busy wake: %v", err)
	default:
	}
	w.api(http.MethodPost, "/api/turn-ended?session="+codexThread, struct{}{}, nil)

	again := <-waker.woken
	if again != first {
		t.Errorf("relayed %q, want the same comments as %q", again, first)
	}
	err := <-relayed
	if err != nil {
		t.Fatalf("relay: %v", err)
	}
	delivered, _ := w.handed(id)
	if !delivered {
		t.Error("the relayed comments must count as delivered")
	}
}
