// Package handoff hands sent comments, at least once, to the agent session that owns the page.
package handoff

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/souvikinator/fusen/internal/sessions"
	"github.com/souvikinator/fusen/internal/store"
)

// Status is how a request for comments ended.
type Status string

// Statuses a request for comments can end with.
const (
	StatusComments Status = "comments"
	StatusNone     Status = "none"
	StatusIdle     Status = "idle"
	StatusTimeout  Status = "timeout"
	// StatusSuperseded means a newer listener took over, or the agent process left the session.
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
	Agent   string
	// Owner is the agent process asking; 0 when unknown.
	Owner int
	// Turn is the agent's own name for the turn that starts or ends, if it gives its turns one.
	Turn string
	// Queued says the agent puts what it is handed in a queue of its own, and fusen hears of none of the session's
	// turns: a hand-over starts no turn to show, and its asks are not followed to the end of one.
	Queued bool
}

// Process is the agent process that asks.
func (q Query) Process() sessions.Process {
	return sessions.Process{Session: q.Session, Agent: q.Agent, Owner: q.Owner}
}

const recheck = store.HandoffLease / 4

// Handoff is safe for concurrent use.
type Handoff struct {
	store    *store.Store
	sessions *sessions.Tracker
	pageURL  func(pageID string) string
}

// New returns a Handoff over st that hands comments to the sessions tracker knows.
func New(st *store.Store, tracker *sessions.Tracker, pageURL func(pageID string) string) *Handoff {
	return &Handoff{store: st, sessions: tracker, pageURL: pageURL}
}

// Pull returns what is waiting right now, without waiting, even in the middle of a turn: its caller
// is the turn that is starting.
// Comments are left for the listener when another live agent process holds the session.
func (h *Handoff) Pull(q Query) (Result, error) {
	if h.sessions.HeldByAnother(q.Process()) {
		return Result{Status: StatusNone}, nil
	}
	result, done, err := h.check(q, true)
	if err != nil || done {
		return result, err
	}
	return Result{Status: StatusNone}, nil
}

// Wait holds until there are comments, the session owns no pages, or the wait ends. A listener is
// never answered while its agent process is in a turn: comments and idle both wait for the turn's end.
func (h *Handoff) Wait(ctx context.Context, q Query, timeout time.Duration) (Result, error) {
	mine, ok := h.sessions.Listen(q.Process())
	if !ok {
		return Result{Status: StatusTaken}, nil
	}
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	again := time.NewTicker(recheck)
	defer again.Stop()
	for ctx.Err() == nil {
		changed := h.store.Changed()
		turned := h.sessions.Changed()
		result, done, err := h.checkBetweenTurns(q)
		switch {
		case err != nil:
			h.sessions.Stopped(q.Session, mine, sessions.ReasonGone)
			return Result{}, err
		case done:
			return h.handOver(ctx, q, mine, result)
		}
		select {
		case <-changed:
		case <-turned:
		case <-again.C:
		case <-mine.Over():
			return Result{Status: StatusSuperseded}, nil
		case <-timer.C:
			h.sessions.Stopped(q.Session, mine, sessions.ReasonTimeout)
			return Result{Status: StatusTimeout}, nil
		case <-ctx.Done():
		}
	}
	h.sessions.Stopped(q.Session, mine, sessions.ReasonGone)
	return Result{}, fmt.Errorf("listener went away: %w", ctx.Err())
}

func (h *Handoff) handOver(ctx context.Context, q Query, mine *sessions.Listener, result Result) (Result, error) {
	if ctx.Err() != nil && result.Handoff != "" {
		_, releaseErr := h.Release(result.Handoff)
		h.sessions.Stopped(q.Session, mine, sessions.ReasonGone)
		return Result{}, errors.Join(fmt.Errorf("listener went away: %w", ctx.Err()), releaseErr)
	}
	h.sessions.Stopped(q.Session, mine, reasonFor(q, result.Status))
	return result, nil
}

func reasonFor(q Query, status Status) sessions.Reason {
	switch {
	case status != StatusComments:
		return sessions.ReasonIdle
	case q.Queued:
		// No turn starts, and the listener asks again at once, as after a wait that ran out.
		return sessions.ReasonTimeout
	default:
		return sessions.ReasonComments
	}
}

// checkBetweenTurns is check for a listener, which is answered nothing while its agent process is in a turn, as the
// agent may still open a page.
func (h *Handoff) checkBetweenTurns(q Query) (result Result, done bool, err error) {
	if h.sessions.InTurn(q.Process()) {
		return Result{}, false, nil
	}
	return h.check(q, false)
}

// check hands over the comments waiting, or says idle once the session owns no pages. forPrompt says a prompt asks for
// them, so they belong to the turn it starts.
func (h *Handoff) check(q Query, forPrompt bool) (result Result, done bool, err error) {
	pages := h.store.PagesOfSession(q.Session)
	handed, taken, err := h.take(q, pages, forPrompt)
	if err != nil || taken {
		return handed, taken, err
	}
	if len(pages) == 0 {
		return Result{Status: StatusIdle}, true, nil
	}
	return Result{}, false, nil
}

func (h *Handoff) take(q Query, pages []store.Page, forPrompt bool) (result Result, taken bool, err error) {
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
	if !q.Queued {
		h.sessions.Handed(q.Process(), sessions.Handover{ID: handoffID, Asks: idsOf(comments), JoinsTurn: forPrompt})
	}
	text := formatPending(byID, comments, h.store.Thread, h.pageURL)
	return Result{Status: StatusComments, Text: text, Handoff: handoffID}, true, nil
}

func idsOf(comments []store.Comment) []string {
	ids := make([]string, len(comments))
	for i := range comments {
		ids[i] = comments[i].ID
	}
	return ids
}

// Confirm marks a hand-over's comments delivered and returns how many.
func (h *Handoff) Confirm(handoffID string) (int, error) {
	count, err := h.store.Confirm(handoffID)
	if err != nil {
		return 0, fmt.Errorf("confirm: %w", err)
	}
	return count, h.sessions.Confirmed(handoffID)
}

// Release puts a hand-over's comments back in the queue and returns how many.
func (h *Handoff) Release(handoffID string) (int, error) {
	count, err := h.store.Release(handoffID)
	h.sessions.Released(handoffID)
	if err != nil {
		return 0, fmt.Errorf("release: %w", err)
	}
	return count, nil
}
