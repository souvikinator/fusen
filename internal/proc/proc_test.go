package proc_test

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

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
	// The child waits for stdin to close before it exits: on macOS getsid fails on a child that has already exited.
	cmd := exec.CommandContext(t.Context(), "sh", "-c", "echo out; echo err >&2; cat >/dev/null")
	hold, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	err = proc.Start(cmd, logFile)
	if err != nil {
		t.Fatal(err)
	}
	session, err := unix.Getsid(cmd.Process.Pid)
	if err != nil || session != cmd.Process.Pid {
		t.Errorf("session %d for process %d, want its own (%v)", session, cmd.Process.Pid, err)
	}
	err = hold.Close()
	if err != nil {
		t.Fatal(err)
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
	taken := filepath.Join(dir, "taken")
	err := os.WriteFile(taken, nil, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	err = proc.Start(exec.CommandContext(t.Context(), "true"), dir)
	if err == nil || !strings.Contains(err.Error(), "open log") {
		t.Errorf("a log that can't be opened: %v", err)
	}
	err = proc.Start(exec.CommandContext(t.Context(), "true"), filepath.Join(taken, "fusen.log"))
	if err == nil || !strings.Contains(err.Error(), "make the log's folder") {
		t.Errorf("a folder that can't be made: %v", err)
	}
	missing := exec.CommandContext(t.Context(), filepath.Join(dir, "no-such-program"))
	err = proc.Start(missing, filepath.Join(dir, "fusen.log"))
	if err == nil || !strings.Contains(err.Error(), "detached") {
		t.Errorf("a program that can't start: %v", err)
	}
}

const (
	tick         = 20 * time.Millisecond
	helperEnv    = "FUSEN_PROC_HELPER_DIR"
	helperPrefix = "TestHelperWatchesItsParent"
)

func startSleep(t *testing.T) *exec.Cmd {
	t.Helper()
	cmd := exec.CommandContext(t.Context(), "sleep", "30")
	err := cmd.Start()
	if err != nil {
		t.Fatal(err)
	}
	return cmd
}

func ended(ctx context.Context, within time.Duration) bool {
	select {
	case <-ctx.Done():
		return true
	case <-time.After(within):
		return false
	}
}

func TestWhileAliveEndsWhenTheProcessIsKilled(t *testing.T) {
	t.Parallel()
	cmd := startSleep(t)
	ctx, cancel := proc.WhileAliveEvery(t.Context(), cmd.Process.Pid, tick)
	defer cancel()
	err := cmd.Process.Signal(syscall.SIGKILL)
	if err != nil {
		t.Fatal(err)
	}
	var exit *exec.ExitError
	err = cmd.Wait()
	if !errors.As(err, &exit) {
		t.Fatalf("waiting for the killed process: %v", err)
	}
	status, ok := exit.Sys().(syscall.WaitStatus)
	if !ok || !status.Signaled() || status.Signal() != syscall.SIGKILL {
		t.Fatalf("process status %v, want killed by SIGKILL", exit)
	}
	if !ended(ctx, 2*time.Second) {
		t.Error("the context is still open after its process was killed")
	}
}

func TestWhileAliveEndsBeforeTheParentTakesNote(t *testing.T) {
	t.Parallel()
	cmd := startSleep(t)
	ctx, cancel := proc.WhileAliveEvery(t.Context(), cmd.Process.Pid, tick)
	defer cancel()
	err := cmd.Process.Kill()
	if err != nil {
		t.Fatal(err)
	}
	// Until Wait, the killed process is a zombie of this one.
	if !ended(ctx, 2*time.Second) {
		t.Error("the context is still open after its process was killed")
	}
	_, killed := errors.AsType[*exec.ExitError](cmd.Wait())
	if !killed {
		t.Fatal("the killed process did not report an exit error")
	}
}

func TestWhileAliveStaysOpenWhileTheProcessLives(t *testing.T) {
	t.Parallel()
	cmd := startSleep(t)
	ctx, cancel := proc.WhileAliveEvery(t.Context(), cmd.Process.Pid, tick)
	if ended(ctx, 10*tick) {
		t.Fatal("the context ended while its process was alive")
	}
	cancel()
	if !ended(ctx, 2*time.Second) {
		t.Error("the context is still open after cancel")
	}
}

func TestWhileAliveEndsWhenItsParentDies(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	// The sh stays up until the helper is watching it, then exits.
	script := `"$0" -test.run='^` + helperPrefix + `$' & ` +
		`i=0; while [ ! -e "$1/ready" ] && [ $i -lt 100 ]; do sleep 0.05; i=$((i+1)); done`
	cmd := exec.CommandContext(t.Context(), "sh", "-c", script, os.Args[0], dir)
	cmd.Env = append(os.Environ(), helperEnv+"="+dir)
	err := cmd.Run()
	if err != nil {
		t.Fatal(err)
	}
	_, err = os.Stat(filepath.Join(dir, "ready"))
	if err != nil {
		t.Fatalf("the helper never started watching: %v", err)
	}
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		_, err = os.Stat(filepath.Join(dir, "ended"))
		if err == nil {
			return
		}
		time.Sleep(tick)
	}
	t.Error("the watcher never noticed its parent died")
}

// TestHelperWatchesItsParent is the child side of the test above; on its
// own it does nothing.
func TestHelperWatchesItsParent(t *testing.T) {
	t.Parallel()
	dir := os.Getenv(helperEnv)
	if dir == "" {
		t.Skip("only runs as a helper process")
	}
	ctx, cancel := proc.WhileAliveEvery(t.Context(), os.Getppid(), tick)
	defer cancel()
	err := os.WriteFile(filepath.Join(dir, "ready"), nil, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	if !ended(ctx, 10*time.Second) {
		t.Fatal("the context never ended")
	}
	err = os.WriteFile(filepath.Join(dir, "ended"), nil, 0o600)
	if err != nil {
		t.Fatal(err)
	}
}

func TestWhileAliveIgnoresPidsThatAreNotProcesses(t *testing.T) {
	t.Parallel()
	for _, pid := range []int{-1, 0, 1} {
		ctx, cancel := proc.WhileAliveEvery(t.Context(), pid, tick)
		if ended(ctx, 5*tick) {
			t.Errorf("pid %d ended the context", pid)
		}
		cancel()
	}
}

func TestExistsSeesLiveAndKilledProcesses(t *testing.T) {
	t.Parallel()
	cmd := startSleep(t)
	if !proc.Exists(cmd.Process.Pid) {
		t.Error("a running process does not exist")
	}
	err := cmd.Process.Kill()
	if err != nil {
		t.Fatal(err)
	}
	_, killed := errors.AsType[*exec.ExitError](cmd.Wait())
	if !killed {
		t.Fatal("the killed process did not report an exit error")
	}
	if proc.Exists(cmd.Process.Pid) {
		t.Error("a reaped process still exists")
	}
	for _, pid := range []int{-1, 0} {
		if proc.Exists(pid) {
			t.Errorf("pid %d exists", pid)
		}
	}
}

func TestExecutableNamesTheProgramAProcessRuns(t *testing.T) {
	t.Parallel()
	got, err := proc.Executable(os.Getpid())
	if err != nil {
		t.Fatal(err)
	}
	want, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	if !sameFile(t, got, want) {
		t.Errorf("program %q, want %q", got, want)
	}
}

func TestExecutableFailsForAProcessThatIsGone(t *testing.T) {
	t.Parallel()
	cmd := exec.CommandContext(t.Context(), "true")
	err := cmd.Run()
	if err != nil {
		t.Fatal(err)
	}
	got, err := proc.Executable(cmd.Process.Pid)
	if err == nil {
		t.Errorf("a process that exited runs %q", got)
	}
}

func sameFile(t *testing.T, first, second string) bool {
	t.Helper()
	one, err := os.Stat(first)
	if err != nil {
		t.Fatal(err)
	}
	two, err := os.Stat(second)
	if err != nil {
		t.Fatal(err)
	}
	return os.SameFile(one, two)
}

func TestOnlyTheSystemsFirstProcessIsAnAdopter(t *testing.T) {
	t.Parallel()
	if os.Geteuid() == 0 {
		t.Skip("root may signal every process, so the first one could be its agent")
	}
	for pid, want := range map[int]bool{1: true, os.Getpid(): false, os.Getppid(): false, 0: false, -1: false} {
		if proc.IsAdopter(pid) != want {
			t.Errorf("IsAdopter(%d) = %v, want %v", pid, !want, want)
		}
	}
}
