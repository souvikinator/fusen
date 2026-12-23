package proc

import (
	"bytes"
	"errors"
	"fmt"

	"golang.org/x/sys/unix"
)

var errNoProgram = errors.New("no program")

// Executable returns the path of the program process pid runs.
func Executable(pid int) (string, error) {
	args, err := unix.SysctlRaw("kern.procargs2", pid)
	if err != nil {
		return "", fmt.Errorf("find the program of process %d: %w", pid, err)
	}
	// The answer is the argument count, a 32-bit number, then the program's path, ended by a zero byte.
	const argc = 4
	path, _, found := bytes.Cut(args[min(argc, len(args)):], []byte{0})
	if !found || len(path) == 0 {
		return "", fmt.Errorf("find the program of process %d: %w", pid, errNoProgram)
	}
	return string(path), nil
}

// isZombie is false for a process the system tells nothing about.
func isZombie(pid int) bool {
	info, err := unix.SysctlKinfoProc("kern.proc.pid", pid)
	if err != nil {
		return false
	}
	const zombie = 5 // SZOMB in sys/proc.h
	return info.Proc.P_stat == zombie
}
