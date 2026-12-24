package agents

import (
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
)

func TestShellQuoteSurvivesTheShell(t *testing.T) {
	t.Parallel()
	paths := []string{
		"/usr/local/bin/fusen",
		"/Users/a b/fusen",
		"/opt/tools(x86)/fusen",
		"/tmp/a;touch pwned/fusen",
		"/tmp/$(id)/`id`/fusen",
		"/tmp/it's/\"q\"/fusen",
		"/tmp/a&b|c<d>e*f~g#h/fusen",
		"/tmp/back\\slash/fusen",
		"/tmp/new\nline/fusen",
	}
	for _, path := range paths {
		t.Run(path, func(t *testing.T) {
			t.Parallel()
			output, err := exec.CommandContext(t.Context(), "sh", "-c", "printf %s "+shellQuote(path)).Output()
			if err != nil {
				t.Fatalf("sh rejected %q: %v", shellQuote(path), err)
			}
			if string(output) != path {
				t.Errorf("the shell read %q, want %q", output, path)
			}
		})
	}
}

func TestAHooksParentIsWhateverStartedItsShell(t *testing.T) {
	t.Parallel()
	// The hook's program is a shell, which runs the file named hook: its first argument.
	dir := t.TempDir()
	program := filepath.Join(dir, "fusen")
	err := os.Symlink("/bin/sh", program)
	if err != nil {
		t.Fatal(err)
	}
	writeFile(t, filepath.Join(dir, "hook"), "echo $PPID\n")
	// With a command left to run after the hook, every shell stays as its parent unless the hook replaces it.
	agent := exec.CommandContext(t.Context(), "sh", "-c", hookCommand(program, "listen", "claude")+"\n:")
	agent.Dir = dir
	output, err := agent.Output()
	if err != nil {
		t.Fatal(err)
	}
	parent := strings.TrimSpace(string(output))
	if parent != strconv.Itoa(os.Getpid()) {
		t.Errorf("the hook's parent is %s, want this process, %d", parent, os.Getpid())
	}
}

func TestAQuotedHookIsStillRecognisedAsFusens(t *testing.T) {
	t.Parallel()
	commands := []string{
		hookCommand("/Users/a b/fusen", "turn-ended", "claude"),
		hookCommand("/usr/local/bin/fusen", "pending-comments", "codex"),
		hookCommand("/usr/local/bin/fusen", "listen", "claude"),
		"/usr/local/bin/fusen hook listen --agent claude",
		"/usr/local/bin/fusen hook resumed",
	}
	for _, command := range commands {
		if !runsFusenHook(command) {
			t.Errorf("%q is not recognised as a fusen hook", command)
		}
	}
}

func TestAHookThatOnlyMentionsFusenIsNotFusens(t *testing.T) {
	t.Parallel()
	commands := []string{
		"say done",
		"echo fusen hook listen",
		"exec say fusen hook listen",
		"exec",
		"fusen hook listen; say done",
		"fusen hook listen && say done",
		"/usr/local/bin/fusen-helper hook listen",
		"fusen hook nope",
		"fusen hook",
		"fusen hook listen --agent",
		"fusen hook listen --verbose claude",
		"fusen hook listen --agent claude extra",
		"'/Users/a b/fusen hook listen",
		"node script.js hook listen",
		`"/usr/local/bin/fusen hook listen --agent claude"`,
	}
	for _, command := range commands {
		if runsFusenHook(command) {
			t.Errorf("%q is taken for a fusen hook", command)
		}
	}
}

func TestShellWordsReadsBackWhatShellQuoteWrites(t *testing.T) {
	t.Parallel()
	paths := []string{
		"/usr/local/bin/fusen", "/Users/a b/fusen", "/tmp/it's/\"q\"/fusen", "/tmp/new\nline/fusen", "/tmp/back\\slash/fusen",
	}
	for _, path := range paths {
		words, ok := shellWords(shellQuote(path) + " hook listen")
		if !ok || !slices.Equal(words, []string{path, "hook", "listen"}) {
			t.Errorf("%q came back as %q (%v)", path, words, ok)
		}
	}
}
