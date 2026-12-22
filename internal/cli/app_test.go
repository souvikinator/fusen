package cli

// The Claude desktop app, which opens its sessions again.

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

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
