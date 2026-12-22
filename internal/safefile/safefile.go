// Package safefile reads and writes files whole, so a crash never leaves half a file.
package safefile

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
)

// PrivateFile and PrivateDir are the permissions for what only the owner may read.
const (
	PrivateFile fs.FileMode = 0o600
	PrivateDir  fs.FileMode = 0o700
)

// Read returns the content of file and whether it exists.
func Read(file string) (data []byte, exists bool, err error) {
	data, err = os.ReadFile(file)
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return nil, false, nil
	case err != nil:
		return nil, false, fmt.Errorf("read %s: %w", file, err)
	default:
		return data, true, nil
	}
}

// Write atomically replaces file with data, through a synced temporary file.
func Write(file string, data []byte, mode fs.FileMode) error {
	temporary, err := writeTemporary(file, data, mode)
	if err != nil {
		return err
	}
	err = os.Rename(temporary, file)
	if err != nil {
		_ = os.Remove(temporary)
		return fmt.Errorf("write %s: %w", file, err)
	}
	syncDir(filepath.Dir(file))
	return nil
}

// WritePrivate is Write for a private file, creating its private directory first.
func WritePrivate(file string, data []byte) error {
	err := os.MkdirAll(filepath.Dir(file), PrivateDir)
	if err != nil {
		return fmt.Errorf("write %s: %w", file, err)
	}
	return Write(file, data, PrivateFile)
}

// Create is Write for a file that must not exist yet; if it does, the error is fs.ErrExist.
func Create(file string, data []byte, mode fs.FileMode) error {
	temporary, err := writeTemporary(file, data, mode)
	if err != nil {
		return err
	}
	linkErr := os.Link(temporary, file)
	_ = os.Remove(temporary)
	if linkErr != nil {
		return fmt.Errorf("create %s: %w", file, linkErr)
	}
	syncDir(filepath.Dir(file))
	return nil
}

func writeTemporary(file string, data []byte, mode fs.FileMode) (string, error) {
	temporary, err := os.CreateTemp(filepath.Dir(file), "."+filepath.Base(file)+".*")
	if err != nil {
		return "", fmt.Errorf("write %s: %w", file, err)
	}
	_, writeErr := temporary.Write(data)
	syncErr := temporary.Sync()
	closeErr := temporary.Close()
	err = errors.Join(writeErr, syncErr, closeErr, os.Chmod(temporary.Name(), mode))
	if err != nil {
		_ = os.Remove(temporary.Name())
		return "", fmt.Errorf("write %s: %w", file, err)
	}
	return temporary.Name(), nil
}

// Best effort: some filesystems can't sync a directory.
func syncDir(dir string) {
	handle, err := os.Open(dir)
	if err == nil {
		_ = handle.Sync()
		_ = handle.Close()
	}
}
