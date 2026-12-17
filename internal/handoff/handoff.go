// Package handoff hands sent comments, at least once, to the agent session that owns the page.
package handoff

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"time"

	"github.com/souvikinator/fusen/internal/presence"
	"github.com/souvikinator/fusen/internal/store"
)

// Status is how a request for comments ended.
type Status string

// Statuses a request for comments can end with.
const (
	StatusComments   Status = "comments"
	StatusNone       Status = "none"
	StatusIdle       Status = "idle"
	StatusTimeout    Status = "timeout"
	StatusSuperseded Status = "superseded"
)

// Result is the answer an agent gets.
type Result struct {
	Status  Status `json:"status"`
	Text    string `json:"text,omitempty"`
	Handoff string `json:"handoff,omitempty"`
}

// Query says which agent is asking.
type Query struct {
	Session string
	Cwd     string
	Agent   string
	Mode    presence.Mode
}

const recheck = store.HandoffLease / 4

// Handoff is safe for concurrent use.
type Handoff struct {
	store    *store.Store
	presence *presence.Tracker
	pageURL  func(pageID string) string

	mu        sync.Mutex
	listeners map[string]*listener
}

type listener struct {
	superseded chan struct{}
}

// New returns a Handoff over st that reports listeners to tracker.
func New(st *store.Store, tracker *presence.Tracker, pageURL func(pageID string) string) *Handoff {
	return &Handoff{store: st, presence: tracker, pageURL: pageURL, listeners: map[string]*listener{}}
}

// Pull returns what is waiting right now, without waiting.
func (h *Handoff) Pull(q Query) (Result, error) {
	result, done, err := h.check(q)
	if err != nil || done {
		return result, err
	}
	return Result{Status: StatusNone}, nil
}

// Wait holds until there are comments, nothing is under review, or the wait ends.
func (h *Handoff) Wait(ctx context.Context, q Query, timeout time.Duration) (Result, error) {
	var mine *listener
	if q.Session != "" {
		mine = h.claim(q)
	}
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	again := time.NewTicker(recheck)
	defer again.Stop()
	for ctx.Err() == nil {
		changed := h.store.Changed()
		result, done, err := h.check(q)
		switch {
		case err != nil:
			h.finish(q.Session, mine, presence.ReasonGone)
			return Result{}, err
		case done:
			return h.handOver(ctx, q.Session, mine, result)
		}
		select {
		case <-changed:
		case <-again.C:
		case <-mine.supersededChan():
			return Result{Status: StatusSuperseded}, nil
		case <-timer.C:
			h.finish(q.Session, mine, presence.ReasonTimeout)
			return Result{Status: StatusTimeout}, nil
		case <-ctx.Done():
		}
	}
	h.finish(q.Session, mine, presence.ReasonGone)
	return Result{}, fmt.Errorf("listener went away: %w", ctx.Err())
}

func (h *Handoff) handOver(ctx context.Context, session string, mine *listener, result Result) (Result, error) {
	if ctx.Err() != nil && result.Handoff != "" {
		_, releaseErr := h.store.Release(result.Handoff)
		h.finish(session, mine, presence.ReasonGone)
		return Result{}, errors.Join(fmt.Errorf("listener went away: %w", ctx.Err()), releaseErr)
	}
	h.finish(session, mine, reasonFor(result.Status))
	return result, nil
}

func (l *listener) supersededChan() <-chan struct{} {
	if l == nil {
		return nil
	}
	return l.superseded
}

func reasonFor(status Status) presence.Reason {
	if status == StatusComments {
		return presence.ReasonComments
	}
	return presence.ReasonIdle
}

func (h *Handoff) claim(q Query) *listener {
	mine := &listener{superseded: make(chan struct{})}
	h.mu.Lock()
	defer h.mu.Unlock()
	older := h.listeners[q.Session]
	if older != nil {
		close(older.superseded)
	}
	h.listeners[q.Session] = mine
	h.presence.Attach(q.Session, q.Mode, q.Agent)
	return mine
}

func (h *Handoff) finish(session string, mine *listener, reason presence.Reason) {
	if mine == nil {
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.listeners[session] != mine {
		return
	}
	delete(h.listeners, session)
	h.presence.Detach(session, reason)
}

func (h *Handoff) check(q Query) (result Result, done bool, err error) {
	pages, err := h.pagesOf(q)
	if err != nil {
		return Result{}, false, err
	}
	ids := make([]string, 0, len(pages))
	reviewing := false
	byID := make(map[string]store.Page, len(pages))
	for _, page := range pages {
		ids = append(ids, page.ID)
		byID[page.ID] = page
		reviewing = reviewing || page.Status == store.PageReview
	}
	handoffID, taken, err := h.store.TakePending(ids)
	if err != nil {
		return Result{}, false, err
	}
	if len(taken) > 0 {
		text := formatPending(byID, taken, h.store.Thread, h.pageURL)
		return Result{Status: StatusComments, Text: text, Handoff: handoffID}, true, nil
	}
	if !reviewing {
		return Result{Status: StatusIdle}, true, nil
	}
	return Result{}, false, nil
}

func (h *Handoff) pagesOf(q Query) ([]store.Page, error) {
	if q.Session == "" {
		return h.store.UnclaimedPages(q.Cwd), nil
	}
	return h.store.ClaimPages(q.Session, q.Cwd)
}
