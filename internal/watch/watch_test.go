package watch

import (
	"errors"
	"fmt"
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

func expecter(t *testing.T, poller *Poller) func(what string, want ...string) {
	t.Helper()
	return func(what string, want ...string) {
		t.Helper()
		got := poller.changed()
		if !slices.Equal(got, want) {
			t.Errorf("%s: told about %v, want %v", what, got, want)
		}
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
	expect := expecter(t, poller)

	poller.Start("p_1", page)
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

	poller.Stop("p_1")
	write(t, page, "v4", start.Add(3*time.Second))
	expect("nobody watches it any more")
	poller.Start("p_1", page)
	expect("watched again: what it missed isn't news")
}

func TestWatchingAgainDoesNotHideAChange(t *testing.T) {
	t.Parallel()
	page := filepath.Join(t.TempDir(), "page.html")
	start := time.Now().Add(-time.Hour)
	write(t, page, "v1", start)
	poller := New(func(string) {})
	poller.Start("p_1", page)
	write(t, page, "v2", start.Add(time.Second))
	poller.Start("p_1", page)
	got := poller.changed()
	if !slices.Equal(got, []string{"p_1"}) {
		t.Errorf("told about %v, want the change", got)
	}
}

func TestAChangeToAFileThePageUsesIsAChangeOfThePage(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	page, style, chart := filepath.Join(dir, "page.html"), filepath.Join(dir, "style.css"), filepath.Join(dir, "chart.png")
	start := time.Now().Add(-time.Hour)
	write(t, page, "v1", start)
	write(t, style, "v1", start)

	poller := New(func(string) {})
	expect := expecter(t, poller)

	err := errors.Join(poller.Use("p_1", style), poller.Use("p_1", chart))
	if err != nil {
		t.Fatal(err)
	}
	poller.Start("p_1", page)
	expect("nothing happened")
	write(t, style, "v2", start.Add(time.Second))
	write(t, page, "v2", start.Add(time.Second))
	expect("two of its files changed: the page is told once", "p_1")
	write(t, chart, "png", start.Add(2*time.Second))
	expect("a file it asked for and didn't find is there now", "p_1")

	poller.Stop("p_1")
	write(t, style, "v3", start.Add(3*time.Second))
	poller.Start("p_1", page)
	expect("watched again: what it missed isn't news")
	write(t, style, "v4", start.Add(4*time.Second))
	expect("watched again: it still watches the files the page loaded before", "p_1")

	poller.Forget("p_1")
	write(t, style, "v5", start.Add(5*time.Second))
	expect("a forgotten page isn't watched")
}

func TestAPageWatchesAtMostMaxFiles(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	poller := New(func(string) {})
	for i := range MaxFiles {
		err := poller.Use("p_1", filepath.Join(dir, fmt.Sprintf("made-up-%d.png", i)))
		if err != nil {
			t.Fatalf("file %d: %v", i, err)
		}
	}
	err := poller.Use("p_1", filepath.Join(dir, "made-up-0.png"))
	if err != nil {
		t.Errorf("a file watched already: %v", err)
	}
	err = poller.Use("p_1", filepath.Join(dir, "one-more.png"))
	if !errors.Is(err, ErrTooManyFiles) {
		t.Errorf("one file more: %v, want ErrTooManyFiles", err)
	}
	err = poller.Use("p_2", filepath.Join(dir, "one-more.png"))
	if err != nil {
		t.Errorf("another page: %v", err)
	}
}
