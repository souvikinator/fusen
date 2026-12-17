// Package proc starts processes that outlive the one that started them.
package proc

import (
	"fmt"
	"os"
	"os/exec"
	"syscall"

	"github.com/souvikinator/fusen/internal/safefile"
)

// Start runs cmd in its own session with its output appended to logFile.
func Start(cmd *exec.Cmd, logFile string) error {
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
