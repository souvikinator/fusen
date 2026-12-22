package proc

import (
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
