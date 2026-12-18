package cli

import (
	"encoding/json"
	"net/http"
	"os"
	"strings"
	"testing"

	"github.com/souvikinator/fusen/internal/agents/codexapp"
	"github.com/souvikinator/fusen/internal/store"
)

func (w *world) stopHook(stdin, agent string) ran {
	return w.run(stdin, "hook", "stop", "--agent", agent, "--session", codexThread, "--timeout", "10s")
}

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

func TestStopHandsCommentsOverTheWayTheAgentTakesThem(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name, agent, stdin string
		code               int
		out, errOut        string
		delivered          bool
	}{
		{"claude wakes by exit code", "claude", "", wakeExitCode, "", "make it blue", true},
		{"codex holds the turn", "codex", "", 0, `"decision":"block"`, "", true},
		{"an unknown agent holds the turn", "someone-new", "", 0, `"decision":"block"`, "", true},
		{"a plugin confirms with ok", "opencode", "ok\n", 0, `{"text":"`, "", true},
		{"a plugin releases on failed", "pi", "failed\n", 0, `{"text":"`, "", false},
		{"a plugin releases on anything else", "omp", "okay\n", 0, `{"text":"`, "", false},
		{"a plugin releases on ok without its newline", "pi", "ok", 0, `{"text":"`, "", false},
		{"a plugin releases when it closes stdin", "opencode", "", 0, `{"text":"`, "", false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()
			w, daemon := codexWorld(t)
			daemon.Set(codexThread, codexapp.NotLoaded)
			id := w.openPage("stop.html", "<p>x</p>")
			w.comment(id, "make it blue", nil)

			got := w.stopHook(c.stdin, c.agent)
			if got.code != c.code {
				t.Fatalf("exit code: %+v", got)
			}
			if !says(got.out, c.out) || !says(got.errOut, c.errOut) {
				t.Errorf("stdout should say %q and stderr %q: %+v", c.out, c.errOut, got)
			}
			delivered, released := w.handed(id)
			if delivered != c.delivered || released == c.delivered {
				t.Errorf("delivered = %v, released = %v, want delivered %v", delivered, released, c.delivered)
			}
			if c.delivered {
				return
			}
			again := w.stopHook("ok\n", c.agent)
			if !strings.Contains(again.out, "make it blue") {
				t.Errorf("released comments should be handed out again: %+v", again)
			}
		})
	}
}

func TestAPluginGetsOneJSONLineWithTheComments(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	id := w.openPage("line.html", "<p>x</p>")
	w.comment(id, "make it blue", nil)
	got := w.stopHook("ok\n", "opencode")
	var line struct {
		Text string `json:"text"`
	}
	err := json.Unmarshal([]byte(got.out), &line)
	if err != nil || !strings.HasSuffix(got.out, "\n") || strings.Count(got.out, "\n") != 1 || !strings.Contains(line.Text, "make it blue") {
		t.Errorf("one JSON line, {\"text\": ...}: %+v", got)
	}
}

func TestAPluginHearsNothingWhenThereIsNothingToDo(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	got := w.stopHook("ok\n", "opencode")
	if got.code != 0 || got.out != "" || got.errOut != "" {
		t.Errorf("nothing is under review: %+v", got)
	}
	w.shutdown()
	got = w.stopHook("ok\n", "opencode")
	if got.code != 0 || got.out != "" || got.errOut != "" {
		t.Errorf("fusen is not running: %+v", got)
	}
	w.serve(mustListen(t, w.vars["FUSEN_PORT"]))
}

func TestAPluginIsToldWhenFusenRefusesIt(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	w.openPage("refused.html", "<p>x</p>")
	err := os.WriteFile(w.cfg.KeyFile(), []byte("not the key"), 0o600)
	if err != nil {
		t.Fatal(err)
	}
	got := w.stopHook("ok\n", "opencode")
	if got.code != 1 || got.out != "" || !strings.HasPrefix(got.errOut, "fusen: ") {
		t.Errorf("a plugin must see the refusal: %+v", got)
	}
	got = w.stopHook("", "claude")
	if got.code != 0 || got.errOut == "" {
		t.Errorf("a hook still fails open: %+v", got)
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
