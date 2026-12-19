package cli

import (
	"encoding/json"
	"net/http"
	"os"
	"strings"
	"testing"

	"github.com/souvikinator/fusen/internal/store"
)

func (w *world) handed(pageID string) (delivered, released bool) {
	w.t.Helper()
	var view struct{ Threads []store.Thread }
	w.api(http.MethodGet, "/api/pages/"+pageID, nil, &view)
	if len(view.Threads) != 1 {
		w.t.Fatalf("threads: %+v", view.Threads)
	}
	thread := view.Threads[0]
	return thread.Status == store.CommentDelivered, thread.Status == store.CommentSent && thread.HandoffID == ""
}

func says(output, want string) bool {
	if want == "" {
		return output == ""
	}
	return strings.Contains(output, want)
}

func (w *world) agentState(pageID string) string {
	w.t.Helper()
	var view struct{ Agent struct{ State string } }
	w.api(http.MethodGet, "/api/pages/"+pageID, nil, &view)
	return view.Agent.State
}

func TestListenMarksTheTurnItselfAndWakesClaudeOnceTheTurnEnded(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	id := w.openPage("listen.html", "<p>x</p>")
	listening := w.hookAsync("listen", "s1", "--agent", "claude")
	waitForState(t, w, id, "working") // before any comment: the listener marked the turn itself

	w.comment(id, "mid turn", nil)
	delivered, _ := w.handed(id)
	if delivered {
		t.Fatal("comments were handed over in the middle of a turn")
	}
	w.endTurn("s1")

	got := receive(t, listening)
	if got.code != wakeExitCode || got.out != "" || !says(got.errOut, "mid turn") {
		t.Errorf("the turn's end must wake the agent with the comment on stderr: %+v", got)
	}
	delivered, _ = w.handed(id)
	if !delivered {
		t.Error("the comment was not confirmed")
	}
}

func TestListenLeavesWhenTheTurnEndsWithNothingUnderReview(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	id := w.openPage("idle.html", "<p>x</p>")
	listening := w.listenThroughATurn(id, "s1")
	done := w.run("", "done", id)
	if done.code != 0 {
		t.Fatalf("done: %+v", done)
	}

	w.endTurn("s1")

	got := receive(t, listening)
	if got.code != 0 || got.out != "" || got.errOut != "" {
		t.Errorf("a listener with nothing to wait for leaves quietly: %+v", got)
	}
}

func TestListenReturnsAtOnceForARunNobodyAttends(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	w.vars["CLAUDE_CODE_SESSION_ID"] = "s1"
	w.vars["CLAUDE_CODE_SESSION_ATTENDED"] = "0"
	id := w.openPage("headless.html", "<p>x</p>")
	w.comment(id, "make it blue", nil)

	got := w.hook("listen", "s1", "--agent", "claude")

	if got.code != 0 || got.out != "" || got.errOut != "" {
		t.Errorf("an unattended listener must return quietly: %+v", got)
	}
	delivered, _ := w.handed(id)
	if delivered {
		t.Error("an unattended listener took the comment")
	}
	state := w.agentState(id)
	if state != "offline" {
		t.Errorf("an unattended listener marked a turn: the page says %q", state)
	}
}

func TestTurnEndedEndsTheTurn(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	w.vars["CLAUDE_CODE_SESSION_ID"] = "s1"
	id := w.openPage("ended.html", "<p>x</p>")
	w.api(http.MethodPost, "/api/turn-started?session=s1&cwd="+w.project, struct{}{}, nil)
	waitForState(t, w, id, "working")

	w.endTurn("s1")

	waitForState(t, w, id, "offline")
}

func TestTurnEndedForAPluginExitsNonZeroWhenFusenRefusesIt(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	w.openPage("refused.html", "<p>x</p>")
	err := os.WriteFile(w.cfg.KeyFile(), []byte("not the key"), 0o600)
	if err != nil {
		t.Fatal(err)
	}

	got := w.hook("turn-ended", "s1", "--agent", "opencode")
	if got.code != 1 || got.out != "" || !strings.HasPrefix(got.errOut, "fusen: ") {
		t.Errorf("a plugin must see the refusal: %+v", got)
	}
	got = w.hook("turn-ended", "s1", "--agent", "claude")
	if got.code != 0 || got.errOut == "" {
		t.Errorf("a hook still fails open, saying why: %+v", got)
	}
}

func TestPendingCommentsAttachWaitingCommentsToThePromptAndMarkNoTurn(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	id := w.openPage("pending.html", "<p>x</p>")
	none := w.hook("pending-comments", "s1", "--agent", "claude")
	if none.code != 0 || none.out != "" || none.errOut != "" {
		t.Fatalf("nothing waits: %+v", none)
	}
	w.comment(id, "make it blue", nil)

	got := w.hook("pending-comments", "s1", "--agent", "claude")

	var prompt struct {
		HookSpecificOutput struct {
			HookEventName     string `json:"hookEventName"`
			AdditionalContext string `json:"additionalContext"`
		} `json:"hookSpecificOutput"`
	}
	err := json.Unmarshal([]byte(got.out), &prompt)
	if err != nil || prompt.HookSpecificOutput.HookEventName != "UserPromptSubmit" || !strings.Contains(prompt.HookSpecificOutput.AdditionalContext, "make it blue") {
		t.Fatalf("hook output: %+v", got)
	}
	delivered, _ := w.handed(id)
	if !delivered {
		t.Error("the comment rode on the prompt, so it counts as delivered")
	}
	state := w.agentState(id)
	if state == "working" {
		t.Error("pending-comments marked a turn: only listen does")
	}
}

func TestAPluginWithNoStdinNeverAnswered(t *testing.T) {
	t.Parallel()
	if pluginAnswered(nil) || pluginAnswered(strings.NewReader("")) || !pluginAnswered(strings.NewReader("ok\n")) {
		t.Error("only a full ok line is an answer")
	}
}

func TestReadHookInputReportsWhatItCannotRead(t *testing.T) {
	t.Parallel()
	input, err := readHookInput(Env{Stdin: strings.NewReader(`{"session_id":"s1","cwd":"/work"}`)})
	if err != nil || input.SessionID != "s1" || input.Cwd != "/work" {
		t.Errorf("good input: %+v, %v", input, err)
	}
	_, err = readHookInput(Env{Stdin: strings.NewReader("")})
	if err != nil {
		t.Errorf("empty input: %v", err)
	}
	_, err = readHookInput(Env{Stdin: strings.NewReader("{not json")})
	if err == nil {
		t.Error("malformed input was accepted")
	}
}
