package agents

import (
	"os/exec"
	"slices"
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

func TestAQuotedHookIsStillRecognisedAsFusens(t *testing.T) {
	t.Parallel()
	commands := []string{
		hookCommand("/Users/a b/fusen", "turn-ended", "claude"),
		`"/Users/a b/fusen" hook stop --agent claude`,
		hookCommand("/usr/local/bin/fusen", "pending-comments", "codex"),
		hookCommand("/usr/local/bin/fusen", "listen", "claude"),
		"/usr/local/bin/fusen hook prompt",
		"/usr/local/bin/fusen hook interrupt",
		"/usr/local/bin/fusen hook ended",
		`node "/old/margin/bin/fusen.js" hook listen --agent claude`,
		`/old/bin/fusen.js hook stop`,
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
		"echo fusen hook stop",
		"fusen hook stop; say done",
		"fusen hook stop && say done",
		"/usr/local/bin/fusen-helper hook stop",
		"fusen hook nope",
		"fusen hook",
		"fusen hook stop --agent",
		"fusen hook stop --verbose claude",
		"fusen hook stop --agent claude extra",
		"'/Users/a b/fusen hook stop",
		"node script.js hook stop",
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
		words, ok := shellWords(shellQuote(path) + " hook stop")
		if !ok || !slices.Equal(words, []string{path, "hook", "stop"}) {
			t.Errorf("%q came back as %q (%v)", path, words, ok)
		}
	}
	words, ok := shellWords(`"/a \"b\" \$c/fusen" x\ y`)
	if !ok || !slices.Equal(words, []string{`/a "b" $c/fusen`, "x y"}) {
		t.Errorf("double quotes and escapes: %q (%v)", words, ok)
	}
}
