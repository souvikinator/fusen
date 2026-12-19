// Package handoff hands sent comments, at least once, to the agent session that owns the page.
package handoff

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"sync"
	"time"

	"github.com/souvikinator/fusen/internal/presence"
	"github.com/souvikinator/fusen/internal/proc"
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
	// StatusTaken means another live agent process already listens for the session.
	StatusTaken Status = "taken"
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
	// Owner is the agent process asking; 0 when unknown.
	Owner int
}

const recheck = store.HandoffLease / 4

// Handoff is safe for concurrent use.
type Handoff struct {
	store    *store.Store
	presence *presence.Tracker
	pageURL  func(pageID string) string

	exists func(pid int) bool

	mu        sync.Mutex
	listeners map[string]listener
}

// listener is the open wait for a session and the agent process it belongs to.
type listener struct {
	done  chan struct{}
	owner int
}

// New returns a Handoff over st that reports listeners to tracker.
func New(st *store.Store, tracker *presence.Tracker, pageURL func(pageID string) string) *Handoff {
	return &Handoff{store: st, presence: tracker, pageURL: pageURL, exists: proc.Exists, listeners: map[string]listener{}}
}

// Pull returns what is waiting right now, without waiting, even in the middle of a turn: its caller
// is the turn that is starting.
// Comments are left for the listener when another live agent process holds the session.
func (h *Handoff) Pull(q Query) (Result, error) {
	if h.heldByAnother(q) {
		return Result{Status: StatusNone}, nil
	}
	result, done, err := h.check(q, false)
	if err != nil || done {
		return result, err
	}
	return Result{Status: StatusNone}, nil
}

// Wait holds until there are comments, nothing is under review, or the wait ends. A listener is
// never answered while its agent process is in a turn: comments and idle both wait for the turn's end.
func (h *Handoff) Wait(ctx context.Context, q Query, timeout time.Duration) (Result, error) {
	var mine chan struct{}
	if q.Session != "" {
		var ok bool
		mine, ok = h.claim(q)
		if !ok {
			return Result{Status: StatusTaken}, nil
		}
	}
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	again := time.NewTicker(recheck)
	defer again.Stop()
	for ctx.Err() == nil {
		changed := h.store.Changed()
		turned := h.presence.Changed()
		result, done, err := h.check(q, h.presence.InTurn(q.Session, q.Owner))
		switch {
		case err != nil:
			h.finish(q.Session, mine, presence.ReasonGone)
			return Result{}, err
		case done:
			return h.handOver(ctx, q.Session, mine, result)
		}
		select {
		case <-changed:
		case <-turned:
		case <-again.C:
		case <-mine:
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

func (h *Handoff) handOver(ctx context.Context, session string, mine chan struct{}, result Result) (Result, error) {
	if ctx.Err() != nil && result.Handoff != "" {
		_, releaseErr := h.store.Release(result.Handoff)
		h.finish(session, mine, presence.ReasonGone)
		return Result{}, errors.Join(fmt.Errorf("listener went away: %w", ctx.Err()), releaseErr)
	}
	h.finish(session, mine, reasonFor(result.Status))
	return result, nil
}

func reasonFor(status Status) presence.Reason {
	if status == StatusComments {
		return presence.ReasonComments
	}
	return presence.ReasonIdle
}

// claim makes q the session's listener, or reports false when another live agent process holds it.
func (h *Handoff) claim(q Query) (mine chan struct{}, claimed bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.heldByAnotherLocked(q) {
		return nil, false
	}
	older, ok := h.listeners[q.Session]
	if ok {
		close(older.done)
	}
	mine = make(chan struct{})
	h.listeners[q.Session] = listener{done: mine, owner: q.Owner}
	h.presence.Attach(q.Session, q.Agent)
	return mine, true
}

func (h *Handoff) heldByAnother(q Query) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.heldByAnotherLocked(q)
}

func (h *Handoff) heldByAnotherLocked(q Query) bool {
	held, ok := h.listeners[q.Session]
	return ok && held.owner != 0 && q.Owner != 0 && held.owner != q.Owner && h.exists(held.owner)
}

func (h *Handoff) finish(session string, mine chan struct{}, reason presence.Reason) {
	if mine == nil {
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	gone := h.listeners[session]
	if gone.done != mine {
		return
	}
	delete(h.listeners, session)
	h.presence.Detach(session, reason, gone.owner)
}

// check answers a listener whose agent process is, or is not, in a turn. In a turn it answers
// nothing, as the agent may still open a page; it only claims the session's pages. Between turns it
// hands over the comments waiting, or says idle once nothing is under review.
func (h *Handoff) check(q Query, inTurn bool) (result Result, done bool, err error) {
	pages, err := h.pagesOf(q)
	if err != nil || inTurn {
		return Result{}, false, err
	}
	handed, taken, err := h.take(pages)
	if err != nil || taken {
		return handed, taken, err
	}
	if !slices.ContainsFunc(pages, func(page store.Page) bool { return page.Status == store.PageReview }) {
		return Result{Status: StatusIdle}, true, nil
	}
	return Result{}, false, nil
}

func (h *Handoff) take(pages []store.Page) (result Result, taken bool, err error) {
	ids := make([]string, 0, len(pages))
	byID := make(map[string]store.Page, len(pages))
	for _, page := range pages {
		ids = append(ids, page.ID)
		byID[page.ID] = page
	}
	handoffID, comments, err := h.store.TakePending(ids)
	if err != nil || len(comments) == 0 {
		return Result{}, false, err
	}
	text := formatPending(byID, comments, h.store.Thread, h.pageURL)
	return Result{Status: StatusComments, Text: text, Handoff: handoffID}, true, nil
}

func (h *Handoff) pagesOf(q Query) ([]store.Page, error) {
	if q.Session == "" {
		return h.store.UnclaimedPages(q.Cwd), nil
	}
	return h.store.ClaimPages(q.Session, q.Cwd)
}
