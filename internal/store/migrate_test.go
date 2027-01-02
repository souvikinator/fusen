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

func TestStepsRunInOrderOnce(t *testing.T) {
	t.Parallel()
	var order []string
	list := []step{recordStep(&order, "one"), recordStep(&order, "two")}
	d := state{Format: firstFormat}
	ran := migrate(&d, list)
	if !ran || d.Format != firstFormat+2 || !slices.Equal(order, []string{"one", "two"}) {
		t.Fatalf("ran=%v format=%d order=%v", ran, d.Format, order)
	}
	ran = migrate(&d, list)
	if ran || len(order) != 2 {
		t.Fatalf("second run: ran=%v order=%v", ran, order)
	}
}

func TestOnlyTheStepsAboveTheFormatRun(t *testing.T) {
	t.Parallel()
	var order []string
	list := []step{recordStep(&order, "one"), recordStep(&order, "two")}
	d := state{Format: firstFormat + 1}
	ran := migrate(&d, list)
	if !ran || d.Format != firstFormat+2 || !slices.Equal(order, []string{"two"}) {
		t.Fatalf("ran=%v format=%d order=%v", ran, d.Format, order)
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
	upgrades := append(slices.Clone(steps), func(d *state) {
		for _, page := range d.Pages {
			page.Title += ", upgraded"
		}
	})
	for range 2 {
		reopened, err := openWith(home, nil, upgrades)
		if err != nil {
			t.Fatal(err)
		}
		upgraded, _ := reopened.Page(page.ID)
		saved := readFile(t, pageFileOf(home, page.ID))
		if upgraded.Title != page.Title+", upgraded" || !strings.Contains(saved, upgraded.Title) || !strings.Contains(saved, `"format": 5`) {
			t.Fatalf("title = %q, saved file = %s", upgraded.Title, saved)
		}
	}
	_, err := Open(home, nil)
	if !errors.Is(err, ErrNewerFormat) {
		t.Errorf("a fusen without the upgrade opened its pages: %v", err)
	}
}

func TestOpenSetsAsideAPageOfNoRelease(t *testing.T) {
	t.Parallel()
	s, home := newStore(t)
	page := mustOpenPage(t, s, "/x/a.html")
	file := pageFileOf(home, page.ID)
	unknown := strings.Replace(readFile(t, file), `"format": 4`, `"format": 2`, 1)
	err := os.WriteFile(file, []byte(unknown), safefile.PrivateFile)
	if err != nil {
		t.Fatal(err)
	}
	reopened, err := Open(home, nil)
	if err != nil || len(reopened.Pages()) != 0 || !strings.Contains(reopened.Recovered(), "no release saved format 2") {
		t.Fatalf("err=%v pages=%v recovered=%q", err, reopened.Pages(), reopened.Recovered())
	}
	aside, err := filepath.Glob(file + ".broken-*")
	if err != nil || len(aside) != 1 || readFile(t, aside[0]) != unknown {
		t.Errorf("the file was not kept aside: %v %v", aside, err)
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

func TestOpenWithoutDataDoesNotCreateAnything(t *testing.T) {
	t.Parallel()
	home := t.TempDir()
	s, err := Open(home, nil)
	if err != nil {
		t.Fatal(err)
	}
	entries, dirErr := os.ReadDir(home)
	if dirErr != nil || len(entries) != 0 || s.data.Format != 4 {
		t.Fatalf("entries=%v err=%v format=%d", entries, dirErr, s.data.Format)
	}
}

func TestAVersionSavedBeforeSourcesTakesItsChecksumAsItsSource(t *testing.T) {
	t.Parallel()
	home := t.TempDir()
	old, err := openWith(home, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	page := mustOpenPage(t, old, "/x/a.html")
	_, _, err = old.AddVersion(NewVersion{PageID: page.ID, HTML: []byte("<p>x</p>"), Checksum: "abc"})
	if err != nil {
		t.Fatal(err)
	}
	upgraded, err := Open(home, nil)
	if err != nil {
		t.Fatal(err)
	}
	version, _ := upgraded.LatestVersion(page.ID)
	saved := readFile(t, pageFileOf(home, page.ID))
	if version.Source != "abc" || !strings.Contains(saved, `"source": "abc"`) || !strings.Contains(saved, `"format": 4`) {
		t.Fatalf("source = %q, saved file = %s", version.Source, saved)
	}
}
