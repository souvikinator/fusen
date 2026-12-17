package config

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"

	"github.com/souvikinator/fusen/internal/safefile"
	"github.com/souvikinator/fusen/internal/token"
)

// KeyHeader carries the owner key on requests from the CLI and agent plugins.
const KeyHeader = "X-Fusen-Key"

// ErrNoKey means there is no key file yet.
var ErrNoKey = errors.New("no owner key yet")

var errEmptyKey = errors.New("the owner key file is empty")

// ReadKey returns the owner key from file.
func ReadKey(file string) (string, error) {
	raw, err := os.ReadFile(file)
	if errors.Is(err, fs.ErrNotExist) {
		return "", ErrNoKey
	}
	if err != nil {
		return "", fmt.Errorf("read owner key: %w", err)
	}
	key := strings.TrimSpace(string(raw))
	if key == "" {
		return "", fmt.Errorf("%w: delete %s and start fusen again", errEmptyKey, file)
	}
	return key, nil
}

// EnsureKey returns the owner key, creating a private key file if there is none.
func EnsureKey(file string) (string, error) {
	key, err := ReadKey(file)
	if !errors.Is(err, ErrNoKey) {
		return key, err
	}
	err = os.MkdirAll(filepath.Dir(file), safefile.PrivateDir)
	if err != nil {
		return "", fmt.Errorf("create owner key: %w", err)
	}
	key = token.New()
	err = safefile.Create(file, []byte(key+"\n"), safefile.PrivateFile)
	if err != nil && !errors.Is(err, fs.ErrExist) {
		return "", err
	}
	return ReadKey(file)
}
