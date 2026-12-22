package store

import (
	"crypto/rand"
	"fmt"
)

type step func(d *state)

// To change the saved shape, append a step.
var steps = []step{upgradeToFormat2, upgradeToFormat3}

func newState() state {
	d := state{Format: len(steps) + 1}
	d.fillMissing()
	return d
}

// Format 3 keeps the shape of the data and moves it from state.json to one folder per page, which
// Open does when it finds state.json; the step only gives the new layout its number.
func upgradeToFormat3(*state) {}

func upgradeToFormat2(d *state) {
	for _, comment := range d.Comments {
		switch {
		case comment.Status == commentDraft:
			comment.Status = CommentPosted
			comment.Private = comment.Author == AuthorUser
		case comment.Author == AuthorAgent && comment.Status == CommentDelivered:
			comment.Status = CommentPosted
		}
	}
	for _, page := range d.Pages {
		if page.ContentKey == "" {
			page.ContentKey = rand.Text()
		}
	}
}

func migrate(d *state, steps []step) (ran bool, err error) {
	current := len(steps) + 1
	format := max(d.Format, 1)
	if format > current {
		return false, fmt.Errorf("format %d, this fusen knows up to %d: %w", format, current, ErrNewerFormat)
	}
	for _, upgrade := range steps[format-1:] {
		upgrade(d)
	}
	d.Format = current
	return format < current, nil
}
