package safefile_test

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"testing"

	"github.com/souvikinator/fusen/internal/safefile"
)

func TestWriteReplacesTheFileAndLeavesNothingElse(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	file := filepath.Join(dir, "settings.json")
	for _, content := range []string{"first", "second"} {
		err := safefile.Write(file, []byte(content), 0o600)
		if err != nil {
			t.Fatal(err)
		}
		got, err := os.ReadFile(file)
		if err != nil || string(got) != content {
			t.Fatalf("file holds %q, want %q (%v)", got, content, err)
		}
	}
	info, err := os.Stat(file)
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Errorf("permissions: %v %v", info, err)
	}
	entries, err := os.ReadDir(dir)
	if err != nil || len(entries) != 1 {
		t.Errorf("the folder holds %v, want only the file (%v)", entries, err)
	}
}

func TestWriteIntoAMissingFolderFailsAndSaysWhere(t *testing.T) {
	t.Parallel()
	file := filepath.Join(t.TempDir(), "nope", "settings.json")
	err := safefile.Write(file, []byte("x"), 0o600)
	if err == nil {
		t.Fatal("writing into a folder that isn't there worked")
	}
}

func TestCreateKeepsTheFileThatWasThereFirst(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	file := filepath.Join(dir, "key")
	err := safefile.Create(file, []byte("first"), 0o600)
	if err != nil {
		t.Fatal(err)
	}
	err = safefile.Create(file, []byte("second"), 0o600)
	if !errors.Is(err, fs.ErrExist) {
		t.Fatalf("creating over a file: %v, want fs.ErrExist", err)
	}
	got, err := os.ReadFile(file)
	if err != nil || string(got) != "first" {
		t.Fatalf("file holds %q (%v), want the first writer's", got, err)
	}
	entries, err := os.ReadDir(dir)
	if err != nil || len(entries) != 1 {
		t.Errorf("the folder holds %v, want only the file (%v)", entries, err)
	}
}

func TestWritePrivateMakesThePrivateFolderFirst(t *testing.T) {
	t.Parallel()
	dir := filepath.Join(t.TempDir(), "state")
	file := filepath.Join(dir, "logins.json")
	err := safefile.WritePrivate(file, []byte("x"))
	if err != nil {
		t.Fatal(err)
	}
	folder, err := os.Stat(dir)
	if err != nil || folder.Mode().Perm() != safefile.PrivateDir {
		t.Errorf("folder: %v %v", folder, err)
	}
	info, err := os.Stat(file)
	if err != nil || info.Mode().Perm() != safefile.PrivateFile {
		t.Errorf("file: %v %v", info, err)
	}
}
