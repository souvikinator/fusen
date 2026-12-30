package cli

import (
	"bytes"
	"context"
	"errors"
	"strings"
	"testing"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/huh"
)

var errTestWork = errors.New("work failed")

func accessibleAsker(input string) (*huhAsker, *bytes.Buffer) {
	var out bytes.Buffer
	return &huhAsker{in: strings.NewReader(input), out: &out, accessible: true}, &out
}

func TestHuhAskerChoosesByNumber(t *testing.T) {
	t.Parallel()
	asker, _ := accessibleAsker("2\n")
	got, err := asker.choose(context.Background(), "Which?", []string{"one", "two", "three"})
	if err != nil || got != 1 {
		t.Errorf("got %d, %v", got, err)
	}
}

func TestHuhAskerAsksAgainOnABadName(t *testing.T) {
	t.Parallel()
	asker, out := accessibleAsker("Bad Name\nreviews\n")
	got, err := asker.text(context.Background(), "Worker name", defaultWorkerName, checkWorkerName)
	if err != nil || got != "reviews" {
		t.Errorf("got %q, %v", got, err)
	}
	if !strings.Contains(out.String(), errWorkerName.Error()) {
		t.Errorf("the bad name isn't explained:\n%s", out)
	}
}

func TestHuhAskerUsesTheFallbackForAnEmptyAnswer(t *testing.T) {
	t.Parallel()
	asker, _ := accessibleAsker("\n")
	got, err := asker.text(context.Background(), "Worker name", defaultWorkerName, checkWorkerName)
	if err != nil || got != defaultWorkerName {
		t.Errorf("got %q, %v", got, err)
	}
}

func TestHuhAskerConfirms(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		answer         string
		fallback, want bool
	}{{"y\n", false, true}, {"n\n", true, false}, {"\n", true, true}, {"\n", false, false}} {
		asker, _ := accessibleAsker(c.answer)
		got, err := asker.confirm(context.Background(), "Deploy?", c.fallback)
		if err != nil || got != c.want {
			t.Errorf("%+v: got %v, %v", c, got, err)
		}
	}
}

func TestSpinPassesTheWorkErrorThrough(t *testing.T) {
	t.Parallel()
	var out bytes.Buffer
	spin := newSpin(Env{Stderr: &out, StderrIsTerminal: true, Getenv: func(string) string { return "" }})
	err := spin(context.Background(), "Checking the name…", func(context.Context) error { return errTestWork })
	if !errors.Is(err, errTestWork) {
		t.Errorf("err = %v", err)
	}
	if !strings.Contains(out.String(), "Checking the name") {
		t.Errorf("nothing was shown:\n%q", out.String())
	}
}

func TestSpinStopsWhenCancelled(t *testing.T) {
	t.Parallel()
	var out bytes.Buffer
	spin := newSpin(Env{Stderr: &out, StderrIsTerminal: true, Getenv: func(string) string { return "" }})
	ctx, cancel := context.WithCancel(context.Background())
	err := spin(ctx, "Waiting…", func(ctx context.Context) error {
		cancel()
		<-ctx.Done()
		return ctx.Err()
	})
	if !errors.Is(err, context.Canceled) {
		t.Errorf("err = %v", err)
	}
}

func TestSpinShowsNothingOffTheTerminal(t *testing.T) {
	t.Parallel()
	var out bytes.Buffer
	spin := newSpin(Env{Stderr: &out, Getenv: func(string) string { return "" }})
	err := spin(context.Background(), "Checking the name…", func(context.Context) error { return nil })
	if err != nil || out.Len() != 0 {
		t.Errorf("err %v, out %q", err, out.String())
	}
}

func TestChoiceListKeepsEveryOptionInViewWhileMoving(t *testing.T) {
	t.Parallel()
	labels := []string{"Work Account", "Home Account", "Log in to another account"}
	var picked int
	var form tea.Model = huh.NewForm(huh.NewGroup(choiceField("Cloudflare account", labels, &picked)))
	form.Init()
	form, _ = form.Update(tea.WindowSizeMsg{Width: 100, Height: 30})
	for range 2 {
		form, _ = form.Update(tea.KeyMsg{Type: tea.KeyDown})
	}
	view := form.View()
	for _, label := range labels {
		if !strings.Contains(view, label) {
			t.Errorf("%q went out of view after moving down:\n%s", label, view)
		}
	}
	if picked != 2 {
		t.Errorf("picked %d, want 2", picked)
	}
}
