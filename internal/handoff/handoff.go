// Package handoff hands sent comments, at least once, to the agent session that owns the page.
package handoff

import (
	"context"
	"errors"
	"fmt"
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

const recheck = store.HandoffLease / 4

// Handoff is safe for concurrent use.
type Handoff struct {
	store    *store.Store
	presence *presence.Tracker
	pageURL  func(pageID string) string

	exists func(pid int) bool
	lost   *lost

	mu        sync.Mutex
	listeners map[string]listener
	// ended is the last named turn each agent process ended.
	ended map[agentProcess]string
}

// agentProcess is an agent process in one of its sessions.
type agentProcess struct {
	session string
	owner   int
}

// listener is the open wait for a session and the agent process it belongs to.
type listener struct {
	done  chan struct{}
	owner int
}

// New returns a Handoff over st that reports listeners to tracker.
func New(st *store.Store, tracker *presence.Tracker, pageURL func(pageID string) string) *Handoff {
	return &Handoff{store: st, presence: tracker, pageURL: pageURL, exists: proc.Exists, lost: newLost(st), listeners: map[string]listener{}, ended: map[agentProcess]string{}}
}

// Pull returns what is waiting right now, without waiting, even in the middle of a turn: its caller
// is the turn that is starting.
// Comments are left for the listener when another live agent process holds the session.
func (h *Handoff) Pull(q Query) (Result, error) {
	if h.heldByAnother(q) {
		return Result{Status: StatusNone}, nil
	}
	result, done, err := h.check(q, false)
	if err != nil {
		return result, err
	}
	if !done {
		return Result{Status: StatusNone}, nil
	}
	if result.Handoff != "" && h.presence.InTurn(q.Session, q.Owner) {
		h.lost.joinedTurn(result.Handoff)
	}
	return result, nil
}

// Wait holds until there are comments, the session owns no pages, or the wait ends. A listener is
// never answered while its agent process is in a turn: comments and idle both wait for the turn's end.
func (h *Handoff) Wait(ctx context.Context, q Query, timeout time.Duration) (Result, error) {
	mine, ok := h.claim(q)
	if !ok {
		return Result{Status: StatusTaken}, nil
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
			return h.handOver(ctx, q, mine, result)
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

func (h *Handoff) handOver(ctx context.Context, q Query, mine chan struct{}, result Result) (Result, error) {
	if ctx.Err() != nil && result.Handoff != "" {
		_, releaseErr := h.Release(result.Handoff)
		h.finish(q.Session, mine, presence.ReasonGone)
		return Result{}, errors.Join(fmt.Errorf("listener went away: %w", ctx.Err()), releaseErr)
	}
	h.finish(q.Session, mine, reasonFor(q, result.Status))
	return result, nil
}

func reasonFor(q Query, status Status) presence.Reason {
	switch {
	case status != StatusComments:
		return presence.ReasonIdle
	case q.Queued:
		// No turn starts, and the listener asks again at once, as after a wait that ran out.
		return presence.ReasonTimeout
	default:
		return presence.ReasonComments
	}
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
// nothing, as the agent may still open a page. Between turns it hands over the comments waiting,
// or says idle once the session owns no pages.
func (h *Handoff) check(q Query, inTurn bool) (result Result, done bool, err error) {
	if inTurn {
		return Result{}, false, nil
	}
	pages := h.store.PagesOfSession(q.Session)
	handed, taken, err := h.take(q, pages)
	if err != nil || taken {
		return handed, taken, err
	}
	if len(pages) == 0 {
		return Result{Status: StatusIdle}, true, nil
	}
	return Result{}, false, nil
}

func (h *Handoff) take(q Query, pages []store.Page) (result Result, taken bool, err error) {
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
		h.lost.handed(q, handoffID, comments)
	}
	text := formatPending(byID, comments, h.store.Thread, h.pageURL)
	return Result{Status: StatusComments, Text: text, Handoff: handoffID}, true, nil
}

// Confirm marks a hand-over's comments delivered and returns how many.
func (h *Handoff) Confirm(handoffID string) (int, error) {
	count, err := h.store.Confirm(handoffID)
	if err != nil {
		return 0, fmt.Errorf("confirm: %w", err)
	}
	return count, h.lost.confirmed(handoffID)
}

// Release puts a hand-over's comments back in the queue and returns how many.
func (h *Handoff) Release(handoffID string) (int, error) {
	count, err := h.store.Release(handoffID)
	h.lost.released(handoffID)
	if err != nil {
		return 0, fmt.Errorf("release: %w", err)
	}
	return count, nil
}

// TurnStarted records that the agent process q.Owner started a turn. The start of a named turn can come after its end:
// Claude does not wait for the hook that reports it, which may have fusen to start first. Such a turn is over.
func (h *Handoff) TurnStarted(q Query) error {
	h.lost.turnStarted(q.Session, q.Owner)
	if h.startTurn(q) {
		return nil
	}
	return h.lost.turnEnded(q.Session, q.Owner)
}

// startTurn shows the turn as running, or reports false when it has already ended.
func (h *Handoff) startTurn(q Query) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	if q.Turn != "" && h.ended[agentProcess{q.Session, q.Owner}] == q.Turn {
		return false
	}
	h.presence.TurnStarted(q.Session, q.Agent, q.Owner)
	return true
}

func (h *Handoff) endTurn(q Query) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if q.Turn != "" {
		h.ended[agentProcess{q.Session, q.Owner}] = q.Turn
	}
	h.presence.TurnEnded(q.Session, q.Owner)
}

// TurnEnded records that the agent process q.Owner's turn ended, and marks the asks that turn got
// and left without an answer.
func (h *Handoff) TurnEnded(q Query) error {
	h.endTurn(q)
	return h.lost.turnEnded(q.Session, q.Owner)
}

// SessionEnded records that the agent process q.Owner went on with another session. Its listener is let go, as fusen
// refuses what the agent would now answer to this session's pages, and what it got and left unanswered is marked.
func (h *Handoff) SessionEnded(q Query) error {
	h.letGo(q)
	h.endTurn(q)
	return h.lost.ownerGone(q.Session, q.Owner)
}

// letGo ends the session's open wait, unless it belongs to another live agent process.
func (h *Handoff) letGo(q Query) {
	h.mu.Lock()
	defer h.mu.Unlock()
	held, ok := h.listeners[q.Session]
	if !ok || h.heldByAnotherLocked(q) {
		return
	}
	close(held.done)
	delete(h.listeners, q.Session)
	h.presence.Detach(q.Session, presence.ReasonGone, held.owner)
}

// OwnerGone marks the asks an agent process got and left without an answer when it went away.
func (h *Handoff) OwnerGone(session string, owner int) error {
	return h.lost.ownerGone(session, owner)
}
