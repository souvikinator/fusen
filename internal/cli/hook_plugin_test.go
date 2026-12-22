package cli

import (
	"encoding/json"
	"io"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/souvikinator/fusen/internal/client"
)

// lineWriter passes each line the command prints to a channel, so a test sees them as they come.
// The command writes one line per Write.
type lineWriter struct{ lines chan string }

func (l lineWriter) Write(p []byte) (int, error) {
	l.lines <- strings.TrimSuffix(string(p), "\n")
	return len(p), nil
}

// pluginListener is a `fusen hook listen` run the way a plugin runs it.
type pluginListener struct {
	lines  chan string
	answer *io.PipeWriter
	done   chan ran
}

func (w *world) listenAsPlugin(agent string) *pluginListener {
	lines := make(chan string, 8)
	reader, writer := io.Pipe()
	done := make(chan ran, 1)
	go func() {
		done <- w.runWith(reader, lineWriter{lines}, "hook", "listen", "--agent", agent, "--session", "s1")
	}()
	return &pluginListener{lines: lines, answer: writer, done: done}
}

func (p *pluginListener) nextLine(t *testing.T) string {
	t.Helper()
	select {
	case line := <-p.lines:
		return line
	case <-time.After(15 * time.Second):
		t.Fatal("the listener printed nothing")
		return ""
	}
}

func (p *pluginListener) reply(t *testing.T, text string) {
	t.Helper()
	if text != "" {
		_, err := io.WriteString(p.answer, text)
		if err != nil {
			t.Fatal(err)
		}
	}
	err := p.answer.Close()
	if err != nil {
		t.Fatal(err)
	}
}

func (p *pluginListener) exit(t *testing.T) ran {
	t.Helper()
	return receive(t, p.done)
}

func TestAPluginListenerSaysItIsListeningThenHandsCommentsOverOnlyAfterTheTurnEnded(t *testing.T) {
	t.Parallel()
	for _, agent := range []string{"opencode", "pi", "omp", "hermes"} {
		t.Run(agent, func(t *testing.T) {
			t.Parallel()
			w := newWorld(t)
			id := w.openPage("plugin.html", "<p>x</p>")
			listener := w.listenAsPlugin(agent)
			first := listener.nextLine(t)
			if first != `{"listening":true}` {
				t.Fatalf("first line = %q, want the listening line", first)
			}
			waitForState(t, w, id, "working")
			w.comment(id, "make it blue", nil)
			select {
			case early := <-listener.lines:
				t.Fatalf("comments came before the turn ended: %q", early)
			default:
			}

			w.endAs(agent)

			var line struct {
				Text string `json:"text"`
			}
			err := json.Unmarshal([]byte(listener.nextLine(t)), &line)
			if err != nil || !strings.Contains(line.Text, "make it blue") {
				t.Fatalf("comments line: %q, %v", line.Text, err)
			}
			listener.reply(t, "ok\n")
			got := listener.exit(t)
			if got.code != 0 || got.errOut != "" {
				t.Errorf("listener: %+v", got)
			}
			delivered, _ := w.handed(id)
			if !delivered {
				t.Error("ok must confirm the comments")
			}
		})
	}
}

func TestAPluginListenerReleasesCommentsUnlessTheAnswerIsOk(t *testing.T) {
	t.Parallel()
	for _, answer := range []string{"failed\n", "okay\n", "ok", ""} {
		t.Run(answer, func(t *testing.T) {
			t.Parallel()
			w := newWorld(t)
			id := w.openPage("release.html", "<p>x</p>")
			w.comment(id, "make it blue", nil)
			first := w.listenAsPlugin("opencode")
			first.nextLine(t)
			w.endAs("opencode")
			first.nextLine(t)
			first.reply(t, answer)
			got := first.exit(t)
			if got.code != 0 {
				t.Fatalf("listener: %+v", got)
			}
			delivered, released := w.handed(id)
			if delivered || !released {
				t.Fatalf("delivered = %v, released = %v, want the comments released", delivered, released)
			}

			again := w.listenAsPlugin("opencode")
			again.nextLine(t)
			w.endAs("opencode")
			var line struct {
				Text string `json:"text"`
			}
			err := json.Unmarshal([]byte(again.nextLine(t)), &line)
			if err != nil || !strings.Contains(line.Text, "make it blue") {
				t.Fatalf("released comments should be handed out again: %q, %v", line.Text, err)
			}
			again.reply(t, "ok\n")
			again.exit(t)
		})
	}
}

func (w *world) endAs(agent string) {
	w.t.Helper()
	ended := w.run("", "hook", "turn-ended", "--agent", agent, "--session", "s1")
	if ended.code != 0 || ended.errOut != "" {
		w.t.Fatalf("turn-ended: %+v", ended)
	}
}

func TestAPluginListenerLeavesWhenTheTurnEndsWithNothingUnderReview(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	listener := w.listenAsPlugin("pi")
	listener.nextLine(t)

	w.endAs("pi")

	got := listener.exit(t)
	if got.code != 0 || got.errOut != "" {
		t.Errorf("listener: %+v", got)
	}
}

func TestAPluginIsNotBotheredWhenFusenCannotStart(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	w.shutdown()
	w.starter = func() error { return client.ErrDidNotStart }
	got := w.run("ok\n", "hook", "listen", "--agent", "opencode", "--session", "s1")
	if got.code != 0 || got.out != "" || !strings.Contains(got.errOut, client.ErrDidNotStart.Error()) {
		t.Errorf("a plugin shows a failed hook to the user, so this one must succeed, and say why on stderr: %+v", got)
	}
	w.serve(mustListen(t, w.vars["FUSEN_PORT"]))
}

func TestAPluginListenerIsToldWhenFusenRefusesIt(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	w.openPage("refused.html", "<p>x</p>")
	err := os.WriteFile(w.cfg.KeyFile(), []byte("not the key"), 0o600)
	if err != nil {
		t.Fatal(err)
	}
	got := w.run("ok\n", "hook", "listen", "--agent", "opencode", "--session", "s1")
	if got.code != 1 || got.out != "" || !strings.HasPrefix(got.errOut, "fusen: ") {
		t.Errorf("a plugin must see the refusal, and no listening line: %+v", got)
	}
	got = w.hook("listen", "s1", "--agent", "claude")
	if got.code != 0 || got.errOut == "" {
		t.Errorf("a hook still fails open, saying why: %+v", got)
	}
}
