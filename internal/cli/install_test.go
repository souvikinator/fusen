package cli

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const (
	claudeSettings = ".claude/settings.json"
	codexHooks     = ".codex/hooks.json"
)

func isConnected(t *testing.T, home, file string) bool {
	t.Helper()
	content, err := os.ReadFile(filepath.Join(home, file))
	if os.IsNotExist(err) {
		return false
	}
	if err != nil {
		t.Fatal(err)
	}
	return strings.Contains(string(content), "fusen hook")
}

func makeFolders(t *testing.T, home string, folders ...string) {
	t.Helper()
	for _, folder := range folders {
		err := os.MkdirAll(filepath.Join(home, folder), 0o755)
		if err != nil {
			t.Fatal(err)
		}
	}
}

// installWorld is a person at a terminal, who answers what fusen install asks.
type installWorld struct {
	in   *installer
	ask  *scriptedAsker
	out  *bytes.Buffer
	home string
}

func newInstallWorld(t *testing.T, answers []string, folders ...string) *installWorld {
	t.Helper()
	home := t.TempDir()
	makeFolders(t, home, folders...)
	var out bytes.Buffer
	ask := &scriptedAsker{answers: answers}
	a := &app{env: Env{
		Stdout: &out, StdinIsTerminal: true, StdoutIsTerminal: true, Home: home,
		Executable: "/usr/local/bin/fusen", Version: "test", Getenv: func(string) string { return "" },
	}}
	return &installWorld{in: &installer{a: a, ask: ask}, ask: ask, out: &out, home: home}
}

func (w *installWorld) run(t *testing.T, dryRun bool, args ...string) string {
	t.Helper()
	w.out.Reset()
	err := w.in.run(context.Background(), args, dryRun)
	if err != nil {
		t.Fatalf("install %v: %v", args, err)
	}
	return w.out.String()
}

func TestInstallConnectsTheAgentsItFoundAfterAYes(t *testing.T) {
	t.Parallel()
	for _, answer := range []string{"y", ""} {
		w := newInstallWorld(t, []string{answer}, ".claude", ".codex")
		out := w.run(t, false)
		if !strings.Contains(out, "Found: Claude Code, Codex.\n") {
			t.Errorf("answer %q: the agents aren't listed:\n%s", answer, out)
		}
		if len(w.ask.asked) != 1 || w.ask.asked[0] != "Connect them?" {
			t.Errorf("answer %q: asked %q", answer, w.ask.asked)
		}
		if !isConnected(t, w.home, claudeSettings) || !isConnected(t, w.home, codexHooks) {
			t.Errorf("answer %q: not both connected:\n%s", answer, out)
		}
	}
}

func TestInstallChangesNothingAfterANo(t *testing.T) {
	t.Parallel()
	w := newInstallWorld(t, []string{"n"}, ".claude")
	out := w.run(t, false)
	if isConnected(t, w.home, claudeSettings) || !strings.Contains(out, "Nothing connected. To connect later:\n  fusen install claude\n") {
		t.Errorf("after a no:\n%s", out)
	}
}

func TestInstallAsksOnlyAboutAgentsThatNeedIt(t *testing.T) {
	t.Parallel()
	w := newInstallWorld(t, []string{"y"}, ".claude", ".codex")
	w.run(t, false, "claude")
	if len(w.ask.asked) != 0 || isConnected(t, w.home, codexHooks) {
		t.Fatalf("asked %q for an agent given by name, or connected another", w.ask.asked)
	}
	out := w.run(t, false)
	if !strings.Contains(out, "Found: Claude Code (already connected), Codex.\n") || w.ask.asked[0] != "Connect Codex?" {
		t.Errorf("asked %q:\n%s", w.ask.asked, out)
	}
	out = w.run(t, false)
	if len(w.ask.asked) != 1 || !strings.Contains(out, "Codex (already connected)") {
		t.Errorf("asked %q with nothing left to connect:\n%s", w.ask.asked, out)
	}
}

func TestInstallSaysWhenAConnectionIsOutOfDate(t *testing.T) {
	t.Parallel()
	w := newInstallWorld(t, []string{"y"}, ".claude")
	w.run(t, false, "claude")
	w.in.a.env.Executable = "/somewhere/else/fusen"
	out := w.run(t, false)
	if !strings.Contains(out, "Found: Claude Code (out of date).\n") || len(w.ask.asked) != 1 {
		t.Errorf("asked %q:\n%s", w.ask.asked, out)
	}
}

func TestInstallNeverConnectsUnaskedOffTheTerminal(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	makeFolders(t, w.home, ".claude", ".codex")
	got := w.run("", "install")
	if got.code != 0 || isConnected(t, w.home, claudeSettings) || isConnected(t, w.home, codexHooks) {
		t.Fatalf("install: %+v", got)
	}
	for _, want := range []string{"Found: Claude Code, Codex.\n", "  fusen install claude\n", "  fusen install codex\n"} {
		if !strings.Contains(got.out, want) {
			t.Errorf("no %q in:\n%s", want, got.out)
		}
	}
}

func TestInstallAllAsksNothing(t *testing.T) {
	t.Parallel()
	w := newInstallWorld(t, nil, ".claude", ".codex")
	out := w.run(t, false, targetAll)
	if !isConnected(t, w.home, claudeSettings) || !isConnected(t, w.home, codexHooks) || len(w.ask.asked) != 0 {
		t.Errorf("asked %q:\n%s", w.ask.asked, out)
	}
}

func TestInstallDryRunAsksAndChangesNothing(t *testing.T) {
	t.Parallel()
	w := newInstallWorld(t, nil, ".claude")
	out := w.run(t, true)
	if len(w.ask.asked) != 0 || isConnected(t, w.home, claudeSettings) || !strings.Contains(out, "Claude Code (dry run):") {
		t.Errorf("asked %q:\n%s", w.ask.asked, out)
	}
}

func TestInstallSaysWhenNoAgentIsHere(t *testing.T) {
	t.Parallel()
	w := newInstallWorld(t, nil)
	for _, args := range [][]string{nil, {targetAll}} {
		out := w.run(t, false, args...)
		if !strings.HasPrefix(out, "No agent found.") || !strings.Contains(out, "claude | codex") || len(w.ask.asked) != 0 {
			t.Errorf("install %v asked %q:\n%s", args, w.ask.asked, out)
		}
	}
}

func TestInstallConnectsTheOthersWhenOneAgentsSettingsAreBroken(t *testing.T) {
	t.Parallel()
	w := newInstallWorld(t, []string{"y"}, ".claude", ".codex")
	err := os.WriteFile(filepath.Join(w.home, claudeSettings), []byte("not json"), 0o644)
	if err != nil {
		t.Fatal(err)
	}
	err = w.in.run(context.Background(), nil, false)
	if err == nil || !strings.Contains(err.Error(), "Claude Code") {
		t.Errorf("err = %v", err)
	}
	out := w.out.String()
	if !strings.Contains(out, "Found: Claude Code (can't be connected), Codex.\n") || !isConnected(t, w.home, codexHooks) {
		t.Errorf("Codex was left out:\n%s", out)
	}
	if len(w.ask.asked) != 1 || w.ask.asked[0] != "Connect Codex?" {
		t.Errorf("asked %q", w.ask.asked)
	}
}
