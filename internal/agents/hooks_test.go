package agents

import (
	"os/exec"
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
	}
	for _, command := range commands {
		if !fusenHook.MatchString(command) {
			t.Errorf("%q is not recognised as a fusen hook", command)
		}
	}
}
