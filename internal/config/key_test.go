package config

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/souvikinator/fusen/internal/safefile"
)

const minKeyLength = 32

func TestEnsureKeyMakesAPrivateKeyOnceAndKeepsIt(t *testing.T) {
	t.Parallel()
	home := filepath.Join(t.TempDir(), "home")
	file := filepath.Join(home, "key")
	_, err := ReadKey(file)
	if !errors.Is(err, ErrNoKey) {
		t.Fatalf("reading a key that isn't there: %v", err)
	}

	key, err := EnsureKey(file)
	if err != nil || len(key) < minKeyLength {
		t.Fatalf("first key = %q, %v", key, err)
	}
	info, err := os.Stat(file)
	if err != nil || info.Mode().Perm() != safefile.PrivateFile {
		t.Errorf("the key file should be private: %v %v", info, err)
	}
	entries, err := os.ReadDir(home)
	if err != nil || len(entries) != 1 {
		t.Errorf("the home holds %v, want only the key (%v)", entries, err)
	}

	again, err := EnsureKey(file)
	if err != nil || again != key {
		t.Errorf("a second start got %q, %v; want the key it has", again, err)
	}
	read, err := ReadKey(file)
	if err != nil || read != key {
		t.Errorf("ReadKey = %q, %v; want the key", read, err)
	}
}

func TestAnEmptyKeyFileIsAnErrorThatSaysWhatToDo(t *testing.T) {
	t.Parallel()
	file := filepath.Join(t.TempDir(), "key")
	err := os.WriteFile(file, []byte("\n"), safefile.PrivateFile)
	if err != nil {
		t.Fatal(err)
	}
	for name, read := range map[string]func(string) (string, error){"ReadKey": ReadKey, "EnsureKey": EnsureKey} {
		_, err = read(file)
		if !errors.Is(err, errEmptyKey) || errors.Is(err, ErrNoKey) {
			t.Fatalf("%s: err = %v", name, err)
		}
		if !strings.Contains(err.Error(), "delete "+file) {
			t.Errorf("%s: the error should say which file to delete: %v", name, err)
		}
	}
	raw, err := os.ReadFile(file)
	if err != nil || string(raw) != "\n" {
		t.Errorf("the empty key file was touched: %q %v", raw, err)
	}
}
