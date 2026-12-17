package watch

import (
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"
)

func write(t *testing.T, file, content string, at time.Time) {
	t.Helper()
	err := os.WriteFile(file, []byte(content), 0o644)
	if err != nil {
		t.Fatal(err)
	}
	err = os.Chtimes(file, at, at)
	if err != nil {
		t.Fatal(err)
	}
}

func TestTellsEachChangeOnceAndOnlyForWatchedFiles(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	page, other := filepath.Join(dir, "page.html"), filepath.Join(dir, "other.html")
	start := time.Now().Add(-time.Hour)
	write(t, page, "v1", start)
	write(t, other, "v1", start)

	poller := New(func(string) {})
	expect := func(what string, want ...string) {
		t.Helper()
		got := poller.changed()
		if !slices.Equal(got, want) {
			t.Errorf("%s: told about %v, want %v", what, got, want)
		}
	}

	poller.Watch("p_1", page)
	expect("nothing happened")
	write(t, page, "v2", start.Add(time.Second))
	write(t, other, "v2", start.Add(time.Second))
	expect("the watched file changed", "p_1")
	expect("the change was told already")
	err := os.Remove(page)
	if err != nil {
		t.Fatal(err)
	}
	expect("the watched file is gone", "p_1")
	write(t, page, "v3", start.Add(2*time.Second))
	expect("the watched file is back", "p_1")

	poller.Forget("p_1")
	write(t, page, "v4", start.Add(3*time.Second))
	expect("nobody watches it any more")
	poller.Watch("p_1", page)
	expect("watched again: what it missed isn't news")
}

func TestWatchingAgainDoesNotHideAChange(t *testing.T) {
	t.Parallel()
	page := filepath.Join(t.TempDir(), "page.html")
	start := time.Now().Add(-time.Hour)
	write(t, page, "v1", start)
	poller := New(func(string) {})
	poller.Watch("p_1", page)
	write(t, page, "v2", start.Add(time.Second))
	poller.Watch("p_1", page)
	got := poller.changed()
	if !slices.Equal(got, []string{"p_1"}) {
		t.Errorf("told about %v, want the change", got)
	}
}
