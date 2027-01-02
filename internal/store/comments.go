package store

import (
	"cmp"
	"slices"
	"time"
)

// NewComment is a comment about to be added.
type NewComment struct {
	ID        string
	CreatedAt Time

	Body      string
	Anchor    Anchor
	ParentID  string
	Author    Author
	GuestName string
	GuestID   string
	Ask       bool
	Private   bool
	Withdrawn bool
	// Place is how the commenter's tab remembered the thing, if it did. A reply has none.
	Place *NewPlace
	// Source is the state of the page's source an answer of the agent's was written on.
	Source string
	// Shown is the state of the page's source the author's tab showed when they started a thread. It is not kept.
	Shown string
}

// Comment returns the comment with this id.
func (s *Store) Comment(id string) (Comment, bool) {
	return lookup(s, commentsOf, id)
}

// Threads returns a page's top-level comments with their replies, oldest first.
func (s *Store) Threads(pageID string) []Thread {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.data.threads(pageID)
}

// Thread returns the thread a top-level comment opens.
func (s *Store) Thread(rootID string) (Thread, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	root := s.data.Comments[rootID]
	if root == nil || root.IsReply() {
		return Thread{}, false
	}
	return s.data.threadOf(root), true
}

func (d *state) threads(pageID string) []Thread {
	all := d.commentsOn(pageID)
	replies := map[string][]Comment{}
	for _, comment := range all {
		if comment.IsReply() {
			parent := string(comment.ParentID)
			replies[parent] = append(replies[parent], comment)
		}
	}
	threads := []Thread{}
	for _, comment := range all {
		if !comment.IsReply() {
			threads = append(threads, Thread{Comment: comment, Replies: append([]Comment{}, replies[comment.ID]...)})
		}
	}
	return threads
}

func (d *state) commentsOn(pageID string) []Comment {
	var comments []Comment
	for _, comment := range d.Comments {
		if comment.PageID == pageID {
			comments = append(comments, *comment)
		}
	}
	sortByCreated(comments)
	return comments
}

func compareCreated(a, b Comment) int {
	return cmp.Or(a.CreatedAt.Compare(b.CreatedAt.Time), cmp.Compare(a.ID, b.ID))
}

func sortByCreated(comments []Comment) { slices.SortFunc(comments, compareCreated) }

func (input *NewComment) check() error {
	switch {
	case input.Ask && input.Author != AuthorUser:
		return ErrNotAsker
	case input.Place != nil && input.ParentID != "":
		return ErrPlaceOnReply
	default:
		return nil
	}
}

// writtenOn is the state of the page's source that decides whether a new comment is ahead of the copy: what the tab of
// an author showed, as it started a thread on the laptop. Nothing from a link or the phone is ahead.
func (input *NewComment) writtenOn() string {
	if input.Author == AuthorUser && input.ParentID == "" && input.GuestID == "" {
		return input.Shown
	}
	return ""
}

// ReleaseHeld publishes the page's threads that wait for it, as a publish that makes no new copy does.
func (s *Store) ReleaseHeld(pageID string) error {
	return s.write(func(d *state) ([]string, error) {
		if !d.releaseHeld(pageID) {
			return nil, nil
		}
		return []string{pageID}, nil
	})
}

// releaseHeld publishes the held threads of a page that are open. A resolved or withdrawn one stays held.
func (d *state) releaseHeld(pageID string) bool {
	released := false
	for _, comment := range d.Comments {
		if comment.PageID == pageID && comment.IsHeld && comment.Status != CommentResolved && !comment.Withdrawn {
			comment.IsHeld = false
			released = true
		}
	}
	return released
}

// AddComment adds a comment, or a reply to a thread's root.
func (s *Store) AddComment(pageID string, input NewComment) (Comment, error) {
	var added Comment
	err := s.write(func(d *state) ([]string, error) {
		if d.Pages[pageID] == nil {
			return nil, ErrNoPage
		}
		err := input.check()
		if err != nil {
			return nil, err
		}
		id, err := d.commentID(input.ID)
		if err != nil {
			return nil, err
		}
		comment := &Comment{
			ID:        id,
			PageID:    pageID,
			Author:    input.Author,
			Body:      input.Body,
			Anchor:    input.Anchor,
			Status:    CommentPosted,
			Private:   input.Private,
			GuestName: input.GuestName,
			GuestID:   input.GuestID,
			Withdrawn: input.Withdrawn,
			Source:    input.Source,
			IsHeld:    d.copyWithout(pageID, input.writtenOn()) != 0,
			CreatedAt: d.writtenAt(input.CreatedAt),
		}
		if input.Ask {
			sentAt := d.now()
			comment.Status, comment.SentAt = CommentSent, &sentAt
		}
		if input.ParentID != "" {
			err = d.attachReply(comment, input.ParentID)
			if err != nil {
				return nil, err
			}
		}
		err = s.keepNewPlace(d, comment, input.Place)
		if err != nil {
			return nil, err
		}
		d.Comments[comment.ID] = comment
		// An answer of the agent's may be the one a change was waiting for.
		d.nameChange(d.rootOf(comment.ID))
		added = *comment
		return []string{pageID}, nil
	})
	return added, err
}

func (d *state) writtenAt(given Time) Time {
	now := d.now()
	if given.IsZero() || given.After(now.Time) {
		return now
	}
	return Time{given.UTC().Truncate(time.Millisecond)}
}

func (d *state) commentID(given string) (string, error) {
	switch {
	case given == "":
		return newID("c", func(id string) bool { return d.Comments[id] != nil }), nil
	case d.Comments[given] != nil:
		return "", ErrCommentExists
	default:
		return given, nil
	}
}

func (d *state) attachReply(reply *Comment, parentID string) error {
	root := d.rootOf(parentID)
	if root == nil || root.PageID != reply.PageID {
		return ErrBadParent
	}
	reply.ParentID = Optional(root.ID)
	reply.Anchor = nil
	reply.Private = reply.Private || root.Private
	if reply.Author == AuthorAgent {
		ask := d.askAnswered(root, parentID)
		if ask != nil {
			reply.AskID = ask.ID
			reply.Private = reply.Private || ask.Private
		}
		d.forEachAsk(root, func(asked *Comment) { asked.UnansweredAt = nil })
	}
	if reply.Author == AuthorUser && root.Status == CommentResolved {
		root.reopen()
	}
	return nil
}

func (d *state) askAnswered(root *Comment, parentID string) *Comment {
	parent := d.Comments[parentID]
	if parent.IsAsk() {
		return parent
	}
	var latest *Comment
	d.forEachAsk(root, func(ask *Comment) {
		if latest == nil || compareCreated(*ask, *latest) > 0 {
			latest = ask
		}
	})
	return latest
}

// forEachAsk calls do with each ask in the thread root opens.
func (d *state) forEachAsk(root *Comment, do func(ask *Comment)) {
	for _, comment := range d.Comments {
		inThread := comment == root || string(comment.ParentID) == root.ID
		if inThread && comment.IsAsk() {
			do(comment)
		}
	}
}

func (c *Comment) reopen() {
	c.ResolvedAt = nil
	switch {
	case c.DeliveredAt != nil:
		c.Status = CommentDelivered
	case c.SentAt != nil:
		c.Status = CommentSent
	default:
		c.Status = CommentPosted
	}
}

func (d *state) rootOf(commentID string) *Comment {
	comment := d.Comments[commentID]
	if comment != nil && comment.IsReply() {
		return d.Comments[string(comment.ParentID)]
	}
	return comment
}

// DeleteComment deletes a message, its question-answer pair, or a whole thread from its root.
func (s *Store) DeleteComment(pageID, id string) error {
	return s.delete(pageID, id, func(thread *Thread) (deletion, error) { return thread.ownerDeletion(id), nil })
}

// DeleteCommentBy deletes a guest's own message, withdrawing it if others depend on it.
func (s *Store) DeleteCommentBy(pageID, guestID, id string) error {
	return s.delete(pageID, id, func(thread *Thread) (deletion, error) { return thread.guestDeletion(id, guestID) })
}

func (s *Store) delete(pageID, id string, planFor func(*Thread) (deletion, error)) error {
	return s.write(func(d *state) ([]string, error) {
		comment := d.Comments[id]
		if comment == nil || comment.PageID != pageID {
			return nil, ErrNoComment
		}
		thread := d.threadOf(d.rootOf(id))
		plan, err := planFor(&thread)
		if err != nil {
			return nil, err
		}
		if plan.withdraw != "" {
			placeholder := d.Comments[plan.withdraw]
			placeholder.Body, placeholder.Withdrawn, placeholder.Photo, placeholder.Changes = "", true, nil, nil
		}
		for _, goneID := range plan.remove {
			delete(d.Comments, goneID)
			d.dropPlace(pageID, goneID)
		}
		return []string{comment.PageID}, nil
	})
}

func (d *state) threadOf(root *Comment) Thread {
	thread := Thread{Comment: *root, Replies: []Comment{}}
	for _, comment := range d.Comments {
		if string(comment.ParentID) == root.ID {
			thread.Replies = append(thread.Replies, *comment)
		}
	}
	sortByCreated(thread.Replies)
	return thread
}

// Reveal makes a private comment, its question and its thread's root public.
func (s *Store) Reveal(pageID, commentID string) (Comment, error) {
	var revealed Comment
	err := s.write(func(d *state) ([]string, error) {
		comment := d.Comments[commentID]
		root := d.rootOf(commentID)
		if comment == nil || root == nil || comment.PageID != pageID {
			return nil, ErrNoComment
		}
		comment.Private, root.Private = false, false
		ask := d.Comments[comment.AskID]
		if ask != nil {
			ask.Private = false
		}
		revealed = *comment
		return []string{comment.PageID}, nil
	})
	return revealed, err
}

// Reopen opens the resolved thread a comment belongs to again.
func (s *Store) Reopen(pageID, commentID string) (Comment, error) {
	var reopened Comment
	err := s.write(func(d *state) ([]string, error) {
		root := d.rootOf(commentID)
		if root == nil || root.PageID != pageID {
			return nil, ErrNoComment
		}
		if root.Status == CommentResolved {
			root.reopen()
		}
		reopened = *root
		return []string{root.PageID}, nil
	})
	return reopened, err
}

// Resolve closes the thread a comment belongs to.
func (s *Store) Resolve(pageID, commentID string) (Comment, error) {
	var resolved Comment
	err := s.write(func(d *state) ([]string, error) {
		root := d.rootOf(commentID)
		if root == nil || root.PageID != pageID {
			return nil, ErrNoComment
		}
		at := d.now()
		root.Status = CommentResolved
		root.ResolvedAt = &at
		root.HandoffID, root.HandedAt = "", nil
		resolved = *root
		return []string{root.PageID}, nil
	})
	return resolved, err
}

// MarkUnanswered notes that the turn which got each of these asks ended with no answer. It skips
// an ask that is not delivered, or that the agent has replied to since it was sent.
func (s *Store) MarkUnanswered(askIDs []string) error {
	return s.write(func(d *state) ([]string, error) {
		at := d.now()
		var touched []string
		for _, id := range askIDs {
			ask := d.Comments[id]
			if ask != nil && ask.IsAsk() && ask.Status == CommentDelivered && ask.UnansweredAt == nil && !d.answered(ask) {
				ask.UnansweredAt = &at
				touched = append(touched, ask.PageID)
			}
		}
		return touched, nil
	})
}

// answered reports whether the agent replied in the ask's thread after the ask was sent.
func (d *state) answered(ask *Comment) bool {
	rootID := d.rootOf(ask.ID).ID
	for _, comment := range d.Comments {
		if comment.Author == AuthorAgent && string(comment.ParentID) == rootID && !comment.CreatedAt.Before(ask.SentAt.Time) {
			return true
		}
	}
	return false
}

// AskAgain sends the asks in a comment's thread that the agent left unanswered once more.
func (s *Store) AskAgain(pageID, commentID string) (Comment, error) {
	var root Comment
	err := s.write(func(d *state) ([]string, error) {
		found := d.rootOf(commentID)
		if found == nil || found.PageID != pageID {
			return nil, ErrNoComment
		}
		at := d.now()
		var touched []string
		d.forEachAsk(found, func(ask *Comment) {
			if ask.UnansweredAt != nil && ask.Status == CommentDelivered {
				ask.Status, ask.SentAt = CommentSent, &at
				ask.DeliveredAt, ask.UnansweredAt = nil, nil
				touched = append(touched, ask.PageID)
			}
		})
		if len(touched) == 0 {
			return nil, ErrNotUnanswered
		}
		root = *found
		return touched, nil
	})
	return root, err
}

// TakePending hands every waiting sent comment on these pages to one listener, oldest first.
func (s *Store) TakePending(pageIDs []string) (handoffID string, taken []Comment, err error) {
	err = s.write(func(d *state) ([]string, error) {
		at := d.now()
		waiting := d.waitingOn(pageIDs, at)
		if len(waiting) == 0 {
			return nil, nil
		}
		handoffID = newID("h", d.handoffExists)
		touched := make([]string, 0, len(waiting))
		for _, comment := range waiting {
			comment.HandoffID, comment.HandedAt = handoffID, &at
			taken = append(taken, *comment)
			touched = append(touched, comment.PageID)
		}
		sortByCreated(taken)
		return touched, nil
	})
	return handoffID, taken, err
}

// waitingOn returns the pages' comments that no agent has yet. Those in a resolved thread wait only once it is open
// again.
func (d *state) waitingOn(pageIDs []string, now Time) []*Comment {
	var waiting []*Comment
	for _, comment := range d.Comments {
		if slices.Contains(pageIDs, comment.PageID) && comment.waiting(now.Time) && !d.isResolved(comment) {
			waiting = append(waiting, comment)
		}
	}
	return waiting
}

func (d *state) isResolved(comment *Comment) bool {
	root := d.rootOf(comment.ID)
	return root != nil && root.Status == CommentResolved
}

func (c *Comment) waiting(now time.Time) bool {
	return c.Status == CommentSent && (c.HandedAt == nil || now.Sub(c.HandedAt.Time) >= HandoffLease)
}

func (c *Comment) deliver(at Time) {
	c.Status = CommentDelivered
	c.DeliveredAt = &at
	c.HandoffID, c.HandedAt = "", nil
}

// HandoffLease is how long a hand-over may go unconfirmed before its comments go to the next listener.
const HandoffLease = time.Minute

func (d *state) handoffExists(id string) bool {
	for _, comment := range d.Comments {
		if comment.HandoffID == id {
			return true
		}
	}
	return false
}

// Confirm marks a hand-over's comments delivered and returns how many.
func (s *Store) Confirm(handoffID string) (int, error) {
	return s.settle(handoffID, func(c *Comment, at Time) { c.deliver(at) })
}

// Release puts a hand-over's comments back in the queue at once.
func (s *Store) Release(handoffID string) (int, error) {
	return s.settle(handoffID, func(c *Comment, _ Time) { c.HandoffID, c.HandedAt = "", nil })
}

func (s *Store) settle(handoffID string, apply func(*Comment, Time)) (int, error) {
	count := 0
	err := s.write(func(d *state) ([]string, error) {
		if handoffID == "" {
			return nil, nil
		}
		at := d.now()
		var touched []string
		for _, comment := range d.Comments {
			if comment.HandoffID == handoffID && comment.Status == CommentSent {
				apply(comment, at)
				count++
				touched = append(touched, comment.PageID)
			}
		}
		return touched, nil
	})
	return count, err
}
