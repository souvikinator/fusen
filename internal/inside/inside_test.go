package inside_test

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"testing"

	"github.com/souvikinator/fusen/internal/inside"
)

func TestRemoveDeletesAFileByFullPathOrName(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	for _, path := range []string{filepath.Join(dir, "full.html"), "named.html"} {
		file := path
		if !filepath.IsAbs(file) {
			file = filepath.Join(dir, file)
		}
		err := os.WriteFile(file, []byte("x"), 0o600)
		if err != nil {
			t.Fatal(err)
		}
		err = inside.Remove(dir, path)
		if err != nil {
			t.Fatal(err)
		}
		_, err = os.Stat(file)
		if !errors.Is(err, fs.ErrNotExist) {
			t.Errorf("%s is still there (%v)", path, err)
		}
	}
}

func TestReadFileReadsAFileByFullPathOrName(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	err := os.WriteFile(filepath.Join(dir, "v-1.html"), []byte("<p>v1</p>"), 0o600)
	if err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{filepath.Join(dir, "v-1.html"), "v-1.html"} {
		data, err := inside.ReadFile(dir, path)
		if err != nil || string(data) != "<p>v1</p>" {
			t.Errorf("reading %s: %q, %v", path, data, err)
		}
	}
}

func TestRemoveOfAMissingFileIsFine(t *testing.T) {
	t.Parallel()
	err := inside.Remove(t.TempDir(), "gone.html")
	if err != nil {
		t.Errorf("removing a missing file: %v", err)
	}
}

func TestNothingOutsideTheFolderCanBeTouched(t *testing.T) {
	t.Parallel()
	parent := t.TempDir()
	dir := filepath.Join(parent, "versions")
	err := os.Mkdir(dir, 0o700)
	if err != nil {
		t.Fatal(err)
	}
	outside := filepath.Join(parent, "settings.json")
	err = os.WriteFile(outside, []byte("{}"), 0o600)
	if err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"../settings.json", outside} {
		err = inside.Remove(dir, path)
		if err == nil {
			t.Errorf("removing %s from inside %s worked", path, dir)
		}
		_, err = inside.ReadFile(dir, path)
		if err == nil {
			t.Errorf("reading %s from inside %s worked", path, dir)
		}
	}
	err = inside.MkdirAll(dir, "../escaped", 0o700)
	if err == nil {
		t.Error("made a folder outside")
	}
	_, err = os.Stat(outside)
	if err != nil {
		t.Errorf("the file outside is gone: %v", err)
	}
}

func TestMkdirAllMakesNestedFolders(t *testing.T) {
	t.Parallel()
	dir := filepath.Join(t.TempDir(), "versions")
	err := inside.MkdirAll(dir, filepath.Join("p_1", "drafts"), 0o700)
	if err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(filepath.Join(dir, "p_1", "drafts"))
	if err != nil || !info.IsDir() || info.Mode().Perm() != 0o700 {
		t.Errorf("folder: %v %v", info, err)
	}
}

func TestRemoveAllDeletesAFolderWithItsContentAndNothingOutside(t *testing.T) {
	t.Parallel()
	parent := t.TempDir()
	dir := filepath.Join(parent, "pages")
	folder := filepath.Join(dir, "p_1", "versions")
	err := os.MkdirAll(folder, 0o700)
	if err != nil {
		t.Fatal(err)
	}
	err = os.WriteFile(filepath.Join(folder, "v-1.html"), []byte("x"), 0o600)
	if err != nil {
		t.Fatal(err)
	}
	outside := filepath.Join(parent, "settings.json")
	err = os.WriteFile(outside, []byte("{}"), 0o600)
	if err != nil {
		t.Fatal(err)
	}
	err = inside.RemoveAll(dir, "../settings.json")
	if err == nil {
		t.Error("removed a file outside the folder")
	}
	err = inside.RemoveAll(dir, "p_1")
	if err != nil {
		t.Fatal(err)
	}
	err = inside.RemoveAll(dir, "p_1")
	if err != nil {
		t.Errorf("removing a folder that is gone: %v", err)
	}
	_, err = os.Stat(filepath.Join(dir, "p_1"))
	if !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("the folder is still there (%v)", err)
	}
	_, err = os.Stat(outside)
	if err != nil {
		t.Errorf("the file outside is gone: %v", err)
	}
}
