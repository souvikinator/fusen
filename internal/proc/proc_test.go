package proc_test

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"golang.org/x/sys/unix"

	"github.com/souvikinator/fusen/internal/proc"
)

func TestStartRunsInItsOwnSessionAndAppendsToTheLog(t *testing.T) {
	t.Parallel()
	logFile := filepath.Join(t.TempDir(), "fusen.log")
	err := os.WriteFile(logFile, []byte("earlier\n"), 0o600)
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.CommandContext(t.Context(), "sh", "-c", "echo out; echo err >&2")
	err = proc.Start(cmd, logFile)
	if err != nil {
		t.Fatal(err)
	}
	session, err := unix.Getsid(cmd.Process.Pid)
	if err != nil || session != cmd.Process.Pid {
		t.Errorf("session %d for process %d, want its own (%v)", session, cmd.Process.Pid, err)
	}
	err = cmd.Wait()
	if err != nil {
		t.Fatal(err)
	}
	log, err := os.ReadFile(logFile)
	if err != nil {
		t.Fatal(err)
	}
	for _, line := range []string{"earlier\n", "out\n", "err\n"} {
		if !strings.Contains(string(log), line) {
			t.Errorf("the log %q is missing %q", log, line)
		}
	}
}

func TestStartMakesAPrivateLog(t *testing.T) {
	t.Parallel()
	logFile := filepath.Join(t.TempDir(), "fusen.log")
	cmd := exec.CommandContext(t.Context(), "true")
	err := proc.Start(cmd, logFile)
	if err != nil {
		t.Fatal(err)
	}
	err = cmd.Wait()
	if err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(logFile)
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Errorf("log permissions: %v (%v)", info, err)
	}
}

func TestStartSaysWhatFailed(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	err := proc.Start(exec.CommandContext(t.Context(), "true"), filepath.Join(dir, "nope", "fusen.log"))
	if err == nil || !strings.Contains(err.Error(), "open log") {
		t.Errorf("a log that can't be opened: %v", err)
	}
	missing := exec.CommandContext(t.Context(), filepath.Join(dir, "no-such-program"))
	err = proc.Start(missing, filepath.Join(dir, "fusen.log"))
	if err == nil || !strings.Contains(err.Error(), "detached") {
		t.Errorf("a program that can't start: %v", err)
	}
}
