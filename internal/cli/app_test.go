package cli

// The desktop apps: Codex's, whose sessions fusen can't follow, and Claude's, which opens its sessions again.

import (
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/souvikinator/fusen/internal/agents/codexapp/codexapptest"
	"github.com/souvikinator/fusen/internal/store"
)

func TestMain(m *testing.M) {
	code, ran := codexapptest.RunAsCodex(os.Args)
	if !ran {
		code = m.Run()
	}
	os.Exit(code)
}

// codexAppWorld is a world whose hooks are run by a stand-in Codex app.
func codexAppWorld(t *testing.T) (*world, *codexapptest.App) {
	t.Helper()
	w := newWorld(t)
	app := codexapptest.StartApp(t)
	w.vars["CODEX_INTERNAL_ORIGINATOR_OVERRIDE"] = "Codex Desktop"
	w.vars["CODEX_SESSION_ID"] = codexThread
	w.parent = app.PID
	return w, app
}

func waitForQueued(t *testing.T, app *codexapptest.App, count int) []codexapptest.Queued {
	t.Helper()
	deadline := time.Now().Add(15 * time.Second)
	for {
		queued := app.Queued(t)
		if len(queued) >= count {
			return queued
		}
		if time.Now().After(deadline) {
			t.Fatalf("queued %+v, want %d messages", queued, count)
		}
		time.Sleep(50 * time.Millisecond)
	}
}

// waitForDelivered waits until every comment on the page is confirmed delivered and none counts as unanswered: fusen
// confirms a hand-over just after the queue takes it.
func waitForDelivered(t *testing.T, w *world, pageID string) {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for {
		var view struct{ Threads []store.Thread }
		w.api(http.MethodGet, "/api/pages/"+pageID, nil, &view)
		settled := !slices.ContainsFunc(view.Threads, func(thread store.Thread) bool {
			return thread.Status != store.CommentDelivered || thread.UnansweredAt != nil
		})
		if settled {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("threads: %+v", view.Threads)
		}
		time.Sleep(50 * time.Millisecond)
	}
}

func TestCommentsForACodexAppSessionGoIntoItsQueueOneAfterAnother(t *testing.T) {
	t.Parallel()
	w, app := codexAppWorld(t)
	id := w.openPage("app.html", "<h1>Pricing</h1>")
	listener := w.backgroundListen()
	waitForState(t, w, id, "listening")

	w.comment(id, "Make the chip green", nil)

	first := waitForQueued(t, app, 1)[0]
	if first.Thread != codexThread || !strings.Contains(first.Text, "Make the chip green") {
		t.Fatalf("queued %+v", first)
	}
	// The app's turns are not reported, so the hand-over must not leave the page working for ever.
	state := w.agentState(id)
	if state == "working" {
		t.Errorf("the page says %q after a queued hand-over", state)
	}
	w.comment(id, "And the title shorter", nil)
	second := waitForQueued(t, app, 2)[1]
	if !strings.Contains(second.Text, "And the title shorter") {
		t.Fatalf("queued %+v", second)
	}
	waitForDelivered(t, w, id)
	waitForState(t, w, id, "listening")

	app.Quit(t)

	ended := receive(t, listener)
	if ended.code != 0 || ended.errOut != "" {
		t.Fatalf("the listener must leave quietly once the app quits: %+v", ended)
	}
	waitForState(t, w, id, "offline")
}

func TestTheEndOfATurnStartsTheListenerForAPageTheTurnOpened(t *testing.T) {
	t.Parallel()
	w, app := codexAppWorld(t)
	early := receive(t, w.backgroundListen()) // the prompt's listener: no page yet, so it leaves
	if early.code != 0 || early.errOut != "" {
		t.Fatalf("background-listen: %+v", early)
	}
	id := w.openPage("first.html", "<p>x</p>")

	ended := w.hook("turn-ended", codexThread, "--agent", "codex")

	if ended.code != 0 || ended.out != "" || ended.errOut != "" {
		t.Fatalf("turn-ended: %+v", ended)
	}
	waitForState(t, w, id, "listening")
	w.comment(id, "make it blue", nil)
	waitForQueued(t, app, 1)
}

func TestTheEndOfATurnStartsNoListenerForATerminalCodexSession(t *testing.T) {
	t.Parallel()
	w, _ := codexWorld(t)
	w.vars["CODEX_SESSION_ID"] = codexThread
	w.openPage("terminal.html", "<p>x</p>")

	ended := w.hook("turn-ended", codexThread, "--agent", "codex")

	if ended.code != 0 || ended.errOut != "" {
		t.Fatalf("turn-ended: %+v", ended)
	}
	select {
	case detached := <-w.detached:
		t.Errorf("a listener was detached: %+v", detached)
	default:
	}
}

func TestAQueueThatFailsLeavesTheCommentForTheNextPrompt(t *testing.T) {
	t.Parallel()
	w, app := codexAppWorld(t)
	id := w.openPage("broken.html", "<p>x</p>")
	app.BreakQueue(t)
	listener := w.backgroundListen()
	waitForState(t, w, id, "listening")

	w.comment(id, "make it blue", nil)

	ended := receive(t, listener)
	if !strings.Contains(ended.errOut, "thread/queue/add") || !strings.Contains(ended.errOut, "the queue is broken") {
		t.Fatalf("the listener must say why: %+v", ended)
	}
	delivered, released := w.handed(id)
	if delivered || !released {
		t.Errorf("delivered %v, released %v; want the comment waiting again", delivered, released)
	}
	prompt := w.hook("pending-comments", codexThread, "--agent", "codex")
	if !strings.Contains(prompt.out, "make it blue") {
		t.Errorf("the next prompt must take it: %+v", prompt)
	}
}

func TestAQueueingListenerIsBackAfterARestart(t *testing.T) {
	t.Parallel()
	w, app := codexAppWorld(t)
	id := w.openPage("restart.html", "<p>x</p>")
	w.backgroundListen()
	waitForState(t, w, id, "listening")

	w.restart()

	waitForState(t, w, id, "listening")
	w.comment(id, "after the restart", nil)
	got := waitForQueued(t, app, 1)[0]
	if !strings.Contains(got.Text, "after the restart") {
		t.Errorf("queued %+v", got)
	}
}

func TestAReopenedClaudeSessionListensWithoutMarkingATurn(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	id := w.openPage("reopened.html", "<p>x</p>")
	listening := w.hookAsync("resumed", "s1", "--agent", "claude")
	waitForState(t, w, id, "listening") // not "working": no turn runs

	w.comment(id, "make it blue", nil)

	got := receive(t, listening)
	if got.code != wakeExitCode || got.out != "" || !strings.Contains(got.errOut, "make it blue") {
		t.Errorf("the comment must wake the agent: %+v", got)
	}
}

func TestAReopenedClaudeSessionTakesWaitingCommentsAtOnce(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	id := w.openPage("waiting.html", "<p>x</p>")
	w.comment(id, "sent while it was closed", nil)

	got := w.hook("resumed", "s1", "--agent", "claude")

	if got.code != wakeExitCode || !strings.Contains(got.errOut, "sent while it was closed") {
		t.Errorf("resumed: %+v", got)
	}
}

func TestAReopenedRunNobodyAttendsDoesNotListen(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	w.vars["CLAUDE_CODE_SESSION_ATTENDED"] = "0"
	id := w.openPage("headless.html", "<p>x</p>")
	w.comment(id, "make it blue", nil)

	got := w.hook("resumed", "s1", "--agent", "claude")

	if got.code != 0 || got.errOut != "" {
		t.Errorf("resumed: %+v", got)
	}
	delivered, _ := w.handed(id)
	if delivered {
		t.Error("an unattended listener took the comment")
	}
}

func TestDoctorWarnsAboutAnOldEngineInTheClaudeApp(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	err := os.MkdirAll(filepath.Join(w.home, "Library", "Application Support", "Claude", "claude-code", "2.1.330"), 0o750)
	if err != nil {
		t.Fatal(err)
	}
	before := w.run("", "doctor")
	if strings.Contains(before.out, "the Claude app") {
		t.Errorf("doctor checks the app of an agent fusen isn't installed for:\n%s", before.out)
	}
	installed := w.run("", "install", "claude")
	if installed.code != 0 {
		t.Fatalf("install: %+v", installed)
	}

	got := w.run("", "doctor")

	if got.code != 0 || !strings.Contains(got.out, "the Claude app runs Claude Code 2.1.330, older than 2.1.335") {
		t.Errorf("doctor: %+v", got)
	}
}
