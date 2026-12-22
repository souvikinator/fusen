// Package inside reads and changes files under a folder and refuses any path that leads out of it.
package inside

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
)

// ReadFile reads path, which must lie under dir.
func ReadFile(dir, path string) ([]byte, error) {
	var data []byte
	err := in(dir, path, func(root *os.Root, name string) error {
		read, err := root.ReadFile(name)
		if err != nil {
			return fmt.Errorf("read: %w", err)
		}
		data = read
		return nil
	})
	return data, err
}

// Remove deletes path, which must lie under dir; a path that is already gone is not an error.
func Remove(dir, path string) error {
	return in(dir, path, func(root *os.Root, name string) error {
		err := root.Remove(name)
		if err != nil && !errors.Is(err, fs.ErrNotExist) {
			return fmt.Errorf("remove: %w", err)
		}
		return nil
	})
}

// RemoveAll deletes path and everything under it; path must lie under dir, and one that is already gone is not an error.
func RemoveAll(dir, path string) error {
	return in(dir, path, func(root *os.Root, name string) error {
		err := root.RemoveAll(name)
		if err != nil {
			return fmt.Errorf("remove all: %w", err)
		}
		return nil
	})
}

// MkdirAll creates dir if needed, then path and any missing parents under it, with mode.
func MkdirAll(dir, path string, mode fs.FileMode) error {
	err := os.MkdirAll(dir, mode)
	if err != nil {
		return fmt.Errorf("make folder: %w", err)
	}
	return in(dir, path, func(root *os.Root, name string) error {
		err := root.MkdirAll(name, mode)
		if err != nil {
			return fmt.Errorf("make folder: %w", err)
		}
		return nil
	})
}

func in(dir, path string, change func(root *os.Root, name string) error) error {
	name, err := nameIn(dir, path)
	if err != nil {
		return err
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return fmt.Errorf("open %s: %w", dir, err)
	}
	err = change(root, name)
	closeErr := root.Close()
	joined := errors.Join(err, closeErr)
	if joined != nil {
		return fmt.Errorf("%s in %s: %w", name, dir, joined)
	}
	return nil
}

func nameIn(dir, path string) (string, error) {
	if !filepath.IsAbs(path) {
		return path, nil
	}
	name, err := filepath.Rel(dir, path)
	if err != nil {
		return "", fmt.Errorf("%s is not in %s: %w", path, dir, err)
	}
	return name, nil
}
