package cli

import (
	"net"
	"os"
	"sync/atomic"
	"testing"
	"time"

	"github.com/souvikinator/fusen/internal/agents/codexapp"
)

const fusenStartsWithin = 10 * time.Second

// stopFusen turns the world's fusen off, and counts how often a hook starts it again.
func (w *world) stopFusen() *atomic.Int32 {
	w.t.Helper()
	w.shutdown()
	var starts atomic.Int32
	w.starter = func() error {
		starts.Add(1)
		listener, err := net.Listen("tcp", "127.0.0.1:"+w.vars["FUSEN_PORT"])
		if err != nil {
			return err
		}
		w.serve(listener)
		return nil
	}
	return &starts
}

func (w *world) waitForFusen() {
	w.t.Helper()
	deadline := time.Now().Add(fusenStartsWithin)
	for !w.client.Alive(w.t.Context()) {
		if time.Now().After(deadline) {
			w.t.Fatal("nothing started fusen")
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func TestAMessageStartsFusenAndItsTurnListensForThePageItOpens(t *testing.T) {
	t.Parallel()
	for _, agent := range []string{"claude", "opencode"} {
		t.Run(agent, func(t *testing.T) {
			t.Parallel()
			w := newWorld(t)
			starts := w.stopFusen()
			listening := w.hookAsync("listen", "s1", "--agent", agent, "--session", "s1")
			w.waitForFusen()

			id := w.openPage("first.html", "<p>x</p>")

			waitForState(t, w, id, "working")
			w.hook("turn-ended", "s1", "--agent", agent, "--session", "s1")
			waitForState(t, w, id, "listening")
			w.comment(id, "first ask", nil)
			receive(t, listening)
			delivered, _ := w.handed(id)
			if starts.Load() != 1 || (agent == "claude") != delivered {
				t.Errorf("started %d times, delivered %v", starts.Load(), delivered)
			}
		})
	}
}

func TestAMessageToCodexStartsFusenFromTheBackground(t *testing.T) {
	t.Parallel()
	w, daemon := codexWorld(t)
	daemon.Set(codexThread, codexapp.Active)
	starts := w.stopFusen()

	listened := w.hook("listen", codexThread, "--agent", "codex")

	if listened.code != 0 || listened.errOut != "" {
		t.Fatalf("listen: %+v", listened)
	}
	w.waitForFusen()
	id := w.openPage("first.html", "<p>x</p>", "--session", codexThread)
	waitForState(t, w, id, "working")
	daemon.Set(codexThread, codexapp.Idle)
	waitForState(t, w, id, "listening")
	if starts.Load() != 1 {
		t.Errorf("started %d times", starts.Load())
	}
	w.hook("session-ended", codexThread, "--agent", "codex")
	receive(t, w.detached)
}

func TestOnlyAMessageStartsFusen(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	starts := w.stopFusen()
	for _, event := range []string{"resumed", "turn-ended", "session-ended", "pending-comments"} {
		got := w.hook(event, "s1", "--agent", "claude")
		if got.code != 0 || got.out != "" || got.errOut != "" {
			t.Errorf("%s with fusen off: %+v", event, got)
		}
	}
	w.vars["CLAUDE_CODE_SESSION_ATTENDED"] = "0"
	unattended := w.hook("listen", "s1", "--agent", "claude")
	if unattended.code != 0 || unattended.errOut != "" {
		t.Errorf("listen in a run nobody attends: %+v", unattended)
	}
	if starts.Load() != 0 {
		t.Errorf("fusen was started %d times", starts.Load())
	}
	w.serve(mustListen(t, w.vars["FUSEN_PORT"]))
}

func TestAHookWhoseAgentDiedFirstDoesNothing(t *testing.T) {
	t.Parallel()
	if os.Geteuid() == 0 {
		t.Skip("for root, no process is another user's")
	}
	w := newWorld(t)
	id := w.openPage("orphan.html", "<p>x</p>")
	const adopter = 1
	w.parent = adopter

	got := w.hook("listen", "s1", "--agent", "claude")

	if got.code != 0 || got.out != "" || got.errOut != "" {
		t.Errorf("listen: %+v", got)
	}
	state := w.agentState(id)
	if state != "offline" {
		t.Errorf("the page says %q for an agent that is dead", state)
	}
}

func TestAClaudeTurnThatEndsBeforeItsStartIsReportedLeavesThePageListening(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	id := w.openPage("quick.html", "<p>x</p>")
	const turn = `{"session_id":"s1","prompt_id":"p1"}`
	ended := w.run(turn, "hook", "turn-ended", "--agent", "claude")
	if ended.code != 0 || ended.errOut != "" {
		t.Fatalf("turn-ended: %+v", ended)
	}

	listening := make(chan ran, 1)
	go func() { listening <- w.run(turn, "hook", "listen", "--agent", "claude") }()

	waitForState(t, w, id, "listening")
	w.comment(id, "heard?", nil)
	got := receive(t, listening)
	if got.code != wakeExitCode || !says(got.errOut, "heard?") {
		t.Errorf("listener: %+v", got)
	}
}

func TestAPageIsNotConnectedOnceItsAgentLeftTheSession(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	id := w.openPage("cleared.html", "<p>x</p>")
	listening := w.listenThroughATurn(id)
	w.endTurn()
	waitForState(t, w, id, "listening")

	left := w.hook("session-ended", "s1", "--agent", "claude")

	if left.code != 0 || left.errOut != "" {
		t.Errorf("session-ended: %+v", left)
	}
	got := receive(t, listening)
	if got.code != 0 || got.out != "" || got.errOut != "" {
		t.Errorf("the listener must leave without waking the agent: %+v", got)
	}
	waitForState(t, w, id, "offline")
}
