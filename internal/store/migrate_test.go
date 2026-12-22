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

func writeLegacy(t *testing.T, home, content string) {
	t.Helper()
	err := os.WriteFile(filepath.Join(home, "state.json"), []byte(content), safefile.PrivateFile)
	if err != nil {
		t.Fatal(err)
	}
}

func readFile(t *testing.T, file string) string {
	t.Helper()
	raw, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}

func TestOpenLeavesCurrentPageFilesAlone(t *testing.T) {
	t.Parallel()
	s, home := newStore(t)
	page := mustOpenPage(t, s, "/x/a.html")
	mustComment(t, s, page.ID, NewComment{Body: "x"})
	file := filepath.Join(home, "pages", page.ID, "page.json")
	before := readFile(t, file)
	_, err := Open(home, nil)
	if err != nil || readFile(t, file) != before {
		t.Fatalf("err=%v file=%s", err, readFile(t, file))
	}
}

func TestOpenUpgradesAPageFileOnce(t *testing.T) {
	t.Parallel()
	s, home := newStore(t)
	page := mustOpenPage(t, s, "/x/a.html")
	file := filepath.Join(home, "pages", page.ID, "page.json")
	older := strings.Replace(readFile(t, file), `"format": 3`, `"format": 2`, 1)
	err := os.WriteFile(file, []byte(older), safefile.PrivateFile)
	if err != nil {
		t.Fatal(err)
	}
	_, err = Open(home, nil)
	if err != nil {
		t.Fatal(err)
	}
	upgraded := readFile(t, file)
	if !strings.Contains(upgraded, `"format": 3`) {
		t.Fatalf("saved file = %s", upgraded)
	}
	_, err = Open(home, nil)
	if err != nil || readFile(t, file) != upgraded {
		t.Fatalf("a second open changed the file: err=%v", err)
	}
}

func TestOpenRefusesANewerPageFormatAndLeavesItBe(t *testing.T) {
	t.Parallel()
	s, home := newStore(t)
	page := mustOpenPage(t, s, "/x/a.html")
	other := mustOpenPage(t, s, "/x/b.html")
	file := filepath.Join(home, "pages", page.ID, "page.json")
	newer := `{"format": 9, "page": {"id": "` + page.ID + `"}, "future": true}`
	err := os.WriteFile(file, []byte(newer), safefile.PrivateFile)
	if err != nil {
		t.Fatal(err)
	}
	otherFile := filepath.Join(home, "pages", other.ID, "page.json")
	otherBefore := readFile(t, otherFile)
	_, err = Open(home, nil)
	if !errors.Is(err, ErrNewerFormat) || readFile(t, file) != newer || readFile(t, otherFile) != otherBefore {
		t.Fatalf("err=%v file=%s", err, readFile(t, file))
	}
	aside, globErr := filepath.Glob(file + ".broken-*")
	if globErr != nil || len(aside) != 0 {
		t.Fatalf("the newer file was set aside: %v %v", aside, globErr)
	}
}

func TestOpenUpgradesTheOldFileAndKeepsItAside(t *testing.T) {
	t.Parallel()
	old := `{
  "pages": {"p_1": {"id": "p_1", "file": "/x/r.html", "title": "R", "status": "review"}},
  "comments": {
    "c_1": {"id": "c_1", "pageId": "p_1", "author": "user", "body": "mine", "status": "draft"},
    "c_2": {"id": "c_2", "pageId": "p_1", "parentId": "c_1", "author": "agent", "body": "ok", "status": "delivered"}}
}`
	home := t.TempDir()
	writeLegacy(t, home, old)
	s, err := Open(home, nil)
	if err != nil {
		t.Fatal(err)
	}
	if readFile(t, filepath.Join(home, "state.json.migrated")) != old {
		t.Fatal("the old file was not kept as state.json.migrated")
	}
	page, _ := s.Page("p_1")
	if page.ContentKey == "" {
		t.Fatal("the page got no content key")
	}
	file := filepath.Join(home, "pages", "p_1", "page.json")
	saved := readFile(t, file)
	if !strings.Contains(saved, `"format": 3`) || strings.Contains(saved, `"draft"`) || strings.Contains(saved, `"delivered"`) {
		t.Fatalf("saved file = %s", saved)
	}
	reopened, err := Open(home, nil)
	if err != nil || readFile(t, file) != saved {
		t.Fatalf("a second open changed the file: err=%v", err)
	}
	kept, _ := reopened.Page("p_1")
	if kept.ContentKey != page.ContentKey {
		t.Fatal("the content key changed on reopen")
	}
}

func TestOpenRefusesANewerOldFileAndLeavesItBe(t *testing.T) {
	t.Parallel()
	newer := `{"format": 9, "pages": {}, "comments": {}, "future": true}`
	home := t.TempDir()
	writeLegacy(t, home, newer)
	_, err := Open(home, nil)
	if !errors.Is(err, ErrNewerFormat) || readFile(t, filepath.Join(home, "state.json")) != newer {
		t.Fatalf("err=%v", err)
	}
	entries, dirErr := os.ReadDir(home)
	if dirErr != nil || len(entries) != 1 {
		t.Fatalf("the folder changed: %v %v", entries, dirErr)
	}
}

func TestOpenWithoutDataDoesNotCreateAnything(t *testing.T) {
	t.Parallel()
	home := t.TempDir()
	s, err := Open(home, nil)
	if err != nil {
		t.Fatal(err)
	}
	entries, dirErr := os.ReadDir(home)
	if dirErr != nil || len(entries) != 0 || s.data.Format != 3 {
		t.Fatalf("entries=%v err=%v format=%d", entries, dirErr, s.data.Format)
	}
}
