package store

import (
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/souvikinator/fusen/internal/safefile"
)

func recordStep(ran *[]string, name string) step {
	return func(*state) {
		*ran = append(*ran, name)
	}
}

func TestAStateWithoutAFormatIsFormatOne(t *testing.T) {
	t.Parallel()
	d := state{Pages: map[string]*Page{"p_1": {ID: "p_1"}}}
	ran, err := migrate(&d, nil)
	if err != nil || ran || d.Format != 1 || d.Pages["p_1"] == nil {
		t.Fatalf("ran=%v err=%v state=%+v", ran, err, d)
	}
}

func TestStepsRunInOrderOnce(t *testing.T) {
	t.Parallel()
	var order []string
	list := []step{recordStep(&order, "one"), recordStep(&order, "two")}
	d := state{}
	ran, err := migrate(&d, list)
	if err != nil || !ran || d.Format != 3 || !slices.Equal(order, []string{"one", "two"}) {
		t.Fatalf("ran=%v err=%v format=%d order=%v", ran, err, d.Format, order)
	}
	ran, err = migrate(&d, list)
	if err != nil || ran || len(order) != 2 {
		t.Fatalf("second run: ran=%v err=%v order=%v", ran, err, order)
	}
}

func TestOnlyTheStepsAboveTheFormatRun(t *testing.T) {
	t.Parallel()
	var order []string
	list := []step{recordStep(&order, "one"), recordStep(&order, "two")}
	d := state{Format: 2}
	_, err := migrate(&d, list)
	if err != nil || d.Format != 3 || !slices.Equal(order, []string{"two"}) {
		t.Fatalf("err=%v format=%d order=%v", err, d.Format, order)
	}
}

func TestANewerFormatIsRefused(t *testing.T) {
	t.Parallel()
	d := state{Format: 5}
	_, err := migrate(&d, []step{recordStep(new([]string), "one")})
	if !errors.Is(err, ErrNewerFormat) {
		t.Fatalf("err = %v", err)
	}
}

func writeState(t *testing.T, content string) string {
	t.Helper()
	file := filepath.Join(t.TempDir(), "state.json")
	err := os.WriteFile(file, []byte(content), safefile.PrivateFile)
	if err != nil {
		t.Fatal(err)
	}
	return file
}

func readFile(t *testing.T, file string) string {
	t.Helper()
	raw, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}

func TestOpenLeavesACurrentFileAlone(t *testing.T) {
	t.Parallel()
	current := `{"format": 2, "pages": {}, "comments": {}}`
	file := writeState(t, current)
	_, err := Open(file, nil)
	if err != nil || readFile(t, file) != current {
		t.Fatalf("err=%v file=%s", err, readFile(t, file))
	}
}

func TestOpenUpgradesTheFileOnceAndKeepsTheOldOneAsBackup(t *testing.T) {
	t.Parallel()
	old := `{
  "pages": {"p_1": {"id": "p_1", "file": "/x/r.html", "title": "R", "status": "review"}},
  "comments": {
    "c_1": {"id": "c_1", "pageId": "p_1", "author": "user", "body": "mine", "status": "draft"},
    "c_2": {"id": "c_2", "pageId": "p_1", "parentId": "c_1", "author": "agent", "body": "ok", "status": "delivered"}}
}`
	file := writeState(t, old)
	s, err := Open(file, nil)
	if err != nil {
		t.Fatal(err)
	}
	if readFile(t, backupOf(file)) != old {
		t.Fatalf("backup = %s", readFile(t, backupOf(file)))
	}
	page, _ := s.Page("p_1")
	if page.ContentKey == "" {
		t.Fatal("the page got no content key")
	}
	saved := readFile(t, file)
	if !strings.Contains(saved, `"format": 2`) || strings.Contains(saved, `"draft"`) || strings.Contains(saved, `"delivered"`) {
		t.Fatalf("saved file = %s", saved)
	}
	_, err = Open(file, nil)
	if err != nil || readFile(t, file) != saved {
		t.Fatalf("a second open changed the file: err=%v", err)
	}
	again, _ := s.Page("p_1")
	reopened, err := Open(file, nil)
	if err != nil {
		t.Fatal(err)
	}
	kept, _ := reopened.Page("p_1")
	if kept.ContentKey != again.ContentKey {
		t.Fatal("the content key changed on reopen")
	}
}

func TestOpenRefusesANewerFormatAndLeavesItBe(t *testing.T) {
	t.Parallel()
	newer := `{"format": 9, "pages": {}, "comments": {}, "future": true}`
	file := writeState(t, newer)
	_, err := Open(file, nil)
	if !errors.Is(err, ErrNewerFormat) || readFile(t, file) != newer {
		t.Fatalf("err=%v file=%s", err, readFile(t, file))
	}
	entries, dirErr := os.ReadDir(filepath.Dir(file))
	if dirErr != nil || len(entries) != 1 {
		t.Fatalf("the folder changed: %v %v", entries, dirErr)
	}
}

func TestOpenWithoutAFileDoesNotCreateOne(t *testing.T) {
	t.Parallel()
	file := filepath.Join(t.TempDir(), "state.json")
	s, err := Open(file, nil)
	if err != nil {
		t.Fatal(err)
	}
	_, statErr := os.Stat(file)
	if !errors.Is(statErr, os.ErrNotExist) || s.data.Format != 2 {
		t.Fatalf("stat=%v format=%d", statErr, s.data.Format)
	}
}
