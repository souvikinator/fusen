package cli

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"io"
	"strings"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/huh"
	"github.com/charmbracelet/huh/spinner"
)

var errCancelled = errors.New("cancelled")

type asker interface {
	choose(ctx context.Context, title string, labels []string) (int, error)
	text(ctx context.Context, title, fallback string, valid func(string) error) (string, error)
	confirm(ctx context.Context, title string, fallback bool) (bool, error)
}

type huhAsker struct {
	in         io.Reader
	out        io.Writer
	accessible bool
}

func newAsker(env Env) *huhAsker {
	return &huhAsker{in: env.Stdin, out: env.Stdout, accessible: env.Getenv("ACCESSIBLE") != ""}
}

func (h *huhAsker) run(ctx context.Context, field huh.Field) error {
	form := huh.NewForm(huh.NewGroup(field)).WithInput(h.in).WithOutput(h.out).WithAccessible(h.accessible)
	err := form.RunWithContext(ctx)
	if errors.Is(err, huh.ErrUserAborted) {
		return errCancelled
	}
	if err != nil {
		return fmt.Errorf("ask you: %w", err)
	}
	return nil
}

func choiceField(title string, labels []string, picked *int) *huh.Select[int] {
	options := make([]huh.Option[int], len(labels))
	for i, label := range labels {
		options[i] = huh.NewOption(label, i)
	}
	return huh.NewSelect[int]().Title(title).Options(options...).Value(picked)
}

func (h *huhAsker) choose(ctx context.Context, title string, labels []string) (int, error) {
	var picked int
	err := h.run(ctx, choiceField(title, labels, &picked))
	return picked, err
}

func (h *huhAsker) text(ctx context.Context, title, fallback string, valid func(string) error) (string, error) {
	var answer string
	field := huh.NewInput().Title(title).Placeholder(fallback).Value(&answer).Validate(func(text string) error {
		return valid(cmp.Or(strings.TrimSpace(text), fallback))
	})
	err := h.run(ctx, field)
	return cmp.Or(strings.TrimSpace(answer), fallback), err
}

func (h *huhAsker) confirm(ctx context.Context, title string, fallback bool) (bool, error) {
	yes := fallback
	err := h.run(ctx, huh.NewConfirm().Title(title).Affirmative("Yes").Negative("No").Value(&yes))
	return yes, err
}

type spinFunc func(ctx context.Context, title string, work func(context.Context) error) error

func plainSpin(ctx context.Context, _ string, work func(context.Context) error) error {
	return work(ctx)
}

func newSpin(env Env) spinFunc {
	if !env.StderrIsTerminal || env.Getenv("NO_COLOR") != "" || env.Getenv("ACCESSIBLE") != "" {
		return plainSpin
	}
	return func(ctx context.Context, title string, work func(context.Context) error) error {
		err := spinner.New().Title(title).Output(env.Stderr).Context(ctx).ActionWithErr(work).Run()
		if errors.Is(err, tea.ErrInterrupted) {
			return errCancelled
		}
		if err != nil {
			return fmt.Errorf("%s: %w", strings.TrimSuffix(title, "…"), err)
		}
		return nil
	}
}
