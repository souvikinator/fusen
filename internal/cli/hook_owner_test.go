package cli

import (
	"errors"
	"os"
	"os/exec"
	"slices"
	"strconv"
	"syscall"
	"testing"
	"time"

	"github.com/souvikinator/fusen/internal/agents/codexapp"
)

func startOwner(t *testing.T) *exec.Cmd {
	t.Helper()
	owner := exec.CommandContext(t.Context(), "sleep", "30")
	err := owner.Start()
	if err != nil {
		t.Fatal(err)
	}
	return owner
}

func killOwner(t *testing.T, owner *exec.Cmd) {
	t.Helper()
	err := owner.Process.Kill()
	if err != nil {
		t.Fatal(err)
	}
	var exit *exec.ExitError
	err = owner.Wait()
	if !errors.As(err, &exit) {
		t.Fatalf("waiting for the killed owner: %v", err)
	}
	status, ok := exit.Sys().(syscall.WaitStatus)
	if !ok || !status.Signaled() || status.Signal() != syscall.SIGKILL {
		t.Fatalf("owner status %v, want killed by SIGKILL", exit)
	}
}

func TestAStopHookEndsQuietlyWhenItsOwnerIsGone(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name  string
		flags func(owner int) []string
	}{
		{"given with the owner flag", func(owner int) []string { return []string{"--owner", strconv.Itoa(owner)} }},
		{"defaulting to the process that started the hook", func(int) []string { return nil }},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()
			w := newWorld(t)
			owner := startOwner(t)
			if c.flags(0) == nil {
				w.parent = owner.Process.Pid
			}
			flags := append([]string{"--agent", "claude", "--timeout", "30s"}, c.flags(owner.Process.Pid)...)
			done := w.holdStopAsync("s1", flags...)

			killOwner(t, owner)
			began := time.Now()
			got := receive(t, done)
			if got.code != 0 || got.out != "" || got.errOut != "" {
				t.Errorf("a hook with nobody left to tell must exit quietly: %+v", got)
			}
			waited := time.Since(began)
			if waited > 5*time.Second {
				t.Errorf("the hook kept waiting %v after its owner was gone", waited)
			}
		})
	}
}

func TestTheRelayWatchesTheAgentNotTheHookThatStartedIt(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name  string
		flags []string
		want  string
	}{
		{"owner given", []string{"--owner", strconv.Itoa(os.Getpid())}, strconv.Itoa(os.Getpid())},
		{"owner defaulted", nil, strconv.Itoa(os.Getppid())},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()
			w, daemon := codexWorld(t)
			w.parent = os.Getppid()
			daemon.Set(codexThread, codexapp.Idle)
			flags := append([]string{"--agent", "codex"}, c.flags...)
			stopped := w.hook("stop", codexThread, flags...)
			if stopped.code != 0 {
				t.Fatalf("stop: %+v", stopped)
			}
			args := (<-w.detached).args
			i := slices.Index(args, "--owner")
			if i < 0 || i+1 >= len(args) || args[i+1] != c.want {
				t.Errorf("relay args %v should carry --owner %s", args, c.want)
			}
		})
	}
}
