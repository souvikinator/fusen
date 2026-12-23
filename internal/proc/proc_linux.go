package proc

import (
	"bytes"
	"fmt"
	"os"
	"strconv"
)

// Executable returns the path of the program process pid runs.
func Executable(pid int) (string, error) {
	path, err := os.Readlink("/proc/" + strconv.Itoa(pid) + "/exe")
	if err != nil {
		return "", fmt.Errorf("find the program of process %d: %w", pid, err)
	}
	return path, nil
}

// isZombie is false for a process the system tells nothing about.
func isZombie(pid int) bool {
	stat, err := os.ReadFile("/proc/" + strconv.Itoa(pid) + "/stat")
	if err != nil {
		return false
	}
	// The state follows the program's name, which is in parentheses and can have some of its own.
	return bytes.HasPrefix(stat[bytes.LastIndexByte(stat, ')')+1:], []byte(" Z"))
}
