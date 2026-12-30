package cli

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

type installWorld struct {
	in   *installer
	ask  *scriptedAsker
	out  *bytes.Buffer
	home string
}

func newInstallWorld(t *testing.T, terminal bool, answers []string, folders ...string) *installWorld {
	t.Helper()
	home := t.TempDir()
	for _, folder := range folders {
		err := os.MkdirAll(filepath.Join(home, folder), 0o755)
		if err != nil {
			t.Fatal(err)
		}
	}
	var out bytes.Buffer
	ask := &scriptedAsker{answers: answers}
	a := &app{env: Env{
		Stdout: &out, StdinIsTerminal: terminal, StdoutIsTerminal: terminal, Home: home,
		Executable: "/usr/local/bin/fusen", Version: "test", Getenv: func(string) string { return "" },
	}}
	return &installWorld{in: &installer{a: a, ask: ask}, ask: ask, out: &out, home: home}
}

func (w *installWorld) run(t *testing.T, target string, dryRun bool) string {
	t.Helper()
	w.out.Reset()
	err := w.in.run(context.Background(), target, dryRun)
	if err != nil {
		t.Fatalf("install %q: %v", target, err)
	}
	return w.out.String()
}

func (w *installWorld) isConnected(t *testing.T, file string) bool {
	t.Helper()
	content, err := os.ReadFile(filepath.Join(w.home, file))
	if os.IsNotExist(err) {
		return false
	}
	if err != nil {
		t.Fatal(err)
	}
	return strings.Contains(string(content), "fusen hook")
}

const (
	claudeSettings = ".claude/settings.json"
	codexHooks     = ".codex/hooks.json"
)

func TestInstallConnectsTheAgentsItFoundAfterAYes(t *testing.T) {
	t.Parallel()
	w := newInstallWorld(t, true, []string{"y"}, ".claude", ".codex")
	out := w.run(t, "", false)
	if !strings.Contains(out, "Found: Claude Code, Codex.\n") {
		t.Errorf("the agents aren't listed:\n%s", out)
	}
	if len(w.ask.asked) != 1 || w.ask.asked[0] != "Connect them?" {
		t.Errorf("asked %q", w.ask.asked)
	}
	if !w.isConnected(t, claudeSettings) || !w.isConnected(t, codexHooks) {
		t.Errorf("not both connected:\n%s", out)
	}
}

func TestInstallChangesNothingAfterANo(t *testing.T) {
	t.Parallel()
	w := newInstallWorld(t, true, []string{"n"}, ".claude")
	out := w.run(t, "", false)
	if w.isConnected(t, claudeSettings) || !strings.Contains(out, "Nothing connected. To connect later:\n  fusen install claude\n") {
		t.Errorf("after a no:\n%s", out)
	}
}

func TestInstallAsksOnlyAboutAgentsThatNeedIt(t *testing.T) {
	t.Parallel()
	w := newInstallWorld(t, true, []string{"y"}, ".claude", ".codex")
	w.run(t, "claude", false)
	if len(w.ask.asked) != 0 {
		t.Fatalf("asked %q for an agent given by name", w.ask.asked)
	}
	out := w.run(t, "", false)
	if !strings.Contains(out, "Found: Claude Code (already connected), Codex.\n") || w.ask.asked[0] != "Connect Codex?" {
		t.Errorf("asked %q:\n%s", w.ask.asked, out)
	}
	out = w.run(t, "", false)
	if len(w.ask.asked) != 1 || !strings.Contains(out, "Codex (already connected)") {
		t.Errorf("asked %q with nothing left to connect:\n%s", w.ask.asked, out)
	}
}

func TestInstallSaysWhenAConnectionIsOutOfDate(t *testing.T) {
	t.Parallel()
	w := newInstallWorld(t, true, []string{"y"}, ".claude")
	w.run(t, "claude", false)
	w.in.a.env.Executable = "/somewhere/else/fusen"
	out := w.run(t, "", false)
	if !strings.Contains(out, "Found: Claude Code (out of date).\n") || len(w.ask.asked) != 1 {
		t.Errorf("asked %q:\n%s", w.ask.asked, out)
	}
}

func TestInstallNeverConnectsUnaskedOffTheTerminal(t *testing.T) {
	t.Parallel()
	w := newInstallWorld(t, false, nil, ".claude", ".codex")
	out := w.run(t, "", false)
	if w.isConnected(t, claudeSettings) || w.isConnected(t, codexHooks) || len(w.ask.asked) != 0 {
		t.Errorf("connected or asked %q:\n%s", w.ask.asked, out)
	}
	if !strings.Contains(out, "fusen install claude\n") || !strings.Contains(out, "fusen install codex\n") {
		t.Errorf("the commands aren't shown:\n%s", out)
	}
}

func TestInstallAllAsksNothing(t *testing.T) {
	t.Parallel()
	w := newInstallWorld(t, false, nil, ".claude", ".codex")
	out := w.run(t, targetAll, false)
	if !w.isConnected(t, claudeSettings) || !w.isConnected(t, codexHooks) || len(w.ask.asked) != 0 {
		t.Errorf("asked %q:\n%s", w.ask.asked, out)
	}
}

func TestInstallDryRunAsksAndChangesNothing(t *testing.T) {
	t.Parallel()
	w := newInstallWorld(t, true, nil, ".claude")
	out := w.run(t, "", true)
	if len(w.ask.asked) != 0 || w.isConnected(t, claudeSettings) || !strings.Contains(out, "Claude Code (dry run):") {
		t.Errorf("asked %q:\n%s", w.ask.asked, out)
	}
}

func TestInstallSaysWhenNoAgentIsHere(t *testing.T) {
	t.Parallel()
	w := newInstallWorld(t, true, nil)
	for _, target := range []string{"", targetAll} {
		out := w.run(t, target, false)
		if !strings.HasPrefix(out, "No agent found.") || len(w.ask.asked) != 0 {
			t.Errorf("install %q asked %q:\n%s", target, w.ask.asked, out)
		}
	}
}
