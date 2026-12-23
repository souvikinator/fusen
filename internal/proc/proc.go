// Package proc starts detached processes, tells when a process has exited, and says which program one runs.
package proc

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"time"

	"golang.org/x/sys/unix"

	"github.com/souvikinator/fusen/internal/safefile"
)

// Start runs cmd in its own session with its output appended to logFile, whose folder it makes on first use.
func Start(cmd *exec.Cmd, logFile string) error {
	err := os.MkdirAll(filepath.Dir(logFile), safefile.PrivateDir)
	if err != nil {
		return fmt.Errorf("make the log's folder: %w", err)
	}
	log, err := os.OpenFile(logFile, os.O_CREATE|os.O_APPEND|os.O_WRONLY, safefile.PrivateFile)
	if err != nil {
		return fmt.Errorf("open log: %w", err)
	}
	defer func() { _ = log.Close() }()
	cmd.Stdout, cmd.Stderr = log, log
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	err = cmd.Start()
	if err != nil {
		return fmt.Errorf("detached: %w", err)
	}
	return nil
}

const pollInterval = time.Second

// WhileAlive returns a copy of ctx that ends once process pid is gone.
// A pid of 1 or less is never watched: its context ends only with ctx or
// the returned cancel function.
func WhileAlive(ctx context.Context, pid int) (context.Context, context.CancelFunc) {
	return watchPid(ctx, pid, pollInterval)
}

func watchPid(ctx context.Context, pid int, every time.Duration) (context.Context, context.CancelFunc) {
	ctx, cancel := context.WithCancel(ctx)
	if pid <= 1 {
		return ctx, cancel
	}
	go func() {
		ticker := time.NewTicker(every)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				if !Exists(pid) {
					cancel()
					return
				}
			}
		}
	}()
	return ctx, cancel
}

// IsAdopter reports whether pid, the parent of a process, is not what started it: the system's first process adopts
// whatever outlives its parent. In a container the agent itself can be the first process. An agent runs as the same
// user as its hooks, so one that belongs to somebody else is no agent.
func IsAdopter(pid int) bool {
	const first = 1
	return pid == first && errors.Is(unix.Kill(pid, 0), unix.EPERM)
}

// Exists reports whether a process with this pid exists. One that has exited doesn't, though the system lists it as a
// zombie until its parent takes note, which may be never.
func Exists(pid int) bool {
	return pid > 0 && !errors.Is(unix.Kill(pid, 0), unix.ESRCH) && !isZombie(pid)
}
