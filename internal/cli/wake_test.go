package cli

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/souvikinator/fusen/internal/agents/codexapp"
	"github.com/souvikinator/fusen/internal/agents/codexapp/codexapptest"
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

func TestAnIdleCodexSessionIsWokenFromOutside(t *testing.T) {
	t.Parallel()
	w, daemon := codexWorld(t)
	id := w.openPage("wake.html", "<h1>Pricing</h1>")
	daemon.Set(codexThread, codexapp.Idle)

	began := time.Now()
	stopped := w.hook("stop", codexThread, "--agent", "codex")
	if stopped.code != 0 || stopped.out != "" || time.Since(began) > 5*time.Second {
		t.Fatalf("the turn must end at once, leaving a relay to listen: %+v", stopped)
	}
	waitForState(t, w, id, "listening")

	w.comment(id, "Make the chip green", nil)
	select {
	case <-daemon.Turned():
	case <-time.After(15 * time.Second):
		t.Fatal("the relay never started a turn")
	}
	turns := daemon.Turns()
	if len(turns) != 1 || turns[0].Thread != codexThread || !strings.Contains(turns[0].Text, "Make the chip green") {
		t.Fatalf("turns: %+v", turns)
	}
	relay := receive(t, w.detached)
	if relay.code != 0 {
		t.Fatalf("relay: %+v", relay)
	}
	var view struct{ Threads []store.Thread }
	w.api(http.MethodGet, "/api/pages/"+id, nil, &view)
	if len(view.Threads) != 1 || view.Threads[0].Status != store.CommentDelivered {
		t.Errorf("the comment must count as delivered once the turn started: %+v", view.Threads)
	}
}

func TestCodexHoldsTheTurnWhenItCantBeWoken(t *testing.T) {
	t.Parallel()
	w, daemon := codexWorld(t)
	id := w.openPage("hold.html", "<h1>Pricing</h1>")
	daemon.Set(codexThread, codexapp.NotLoaded)
	assertHolds(t, w, id)

	daemon.Set(codexThread, codexapp.Idle)
	installed := w.run("", "install", "codex", "--wake", "hold")
	if installed.code != 0 || !strings.Contains(installed.out, "each turn holds open") {
		t.Fatalf("install --wake hold: %+v", installed)
	}
	assertHolds(t, w, id)

	installed = w.run("", "install", "codex", "--wake", "daemon")
	if installed.code != 0 || !strings.Contains(installed.out, "start a turn through Codex's app-server daemon") {
		t.Fatalf("install --wake daemon: %+v", installed)
	}
}

func assertHolds(t *testing.T, w *world, id string) {
	t.Helper()
	holding := w.holdStopAsync(codexThread, "--agent", "codex")
	w.comment(id, "Shorter title", nil)
	held := receive(t, holding)
	var decision struct {
		Decision string `json:"decision"`
		Reason   string `json:"reason"`
	}
	err := json.Unmarshal([]byte(held.out), &decision)
	if err != nil || decision.Decision != "block" || !strings.Contains(decision.Reason, "Shorter title") {
		t.Fatalf("the stop hook must hold and hand the comment over: %+v", held)
	}
}

func TestWakeOnlyAppliesToCodex(t *testing.T) {
	t.Parallel()
	w, _ := codexWorld(t)
	for _, args := range [][]string{
		{"install", "opencode", "--wake", "hold"},
		{"install", "all", "--wake", "hold"},
		{"install", "codex", "--wake", "sometimes"},
	} {
		got := w.run("", args...)
		if got.code == 0 {
			t.Errorf("%v must be refused: %+v", args, got)
		}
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
