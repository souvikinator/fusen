// Package store keeps pages and their comment threads, each page saved in its own folder (see layout.go).
package store

import (
	"bytes"
	"encoding/json"
	"fmt"
	"slices"
	"time"
)

// CommentStatus is where a comment stands.
type CommentStatus string

// Comment statuses.
const (
	CommentPosted    CommentStatus = "posted"
	CommentSent      CommentStatus = "sent"
	CommentDelivered CommentStatus = "delivered"
	CommentResolved  CommentStatus = "resolved"
)

// Author is who wrote a comment.
type Author string

// Authors. What a guest writes is untrusted.
const (
	AuthorUser  Author = "user"
	AuthorAgent Author = "agent"
	AuthorGuest Author = "guest"
)

const timeLayout = "2006-01-02T15:04:05.000Z07:00"

// Time is a UTC timestamp that reads and writes like JavaScript's toISOString().
type Time struct{ time.Time }

// Now is the current time, at millisecond precision like the JSON it becomes.
func Now() Time { return Time{time.Now().UTC().Truncate(time.Millisecond)} }

// MarshalJSON writes the timestamp in toISOString() form.
func (t Time) MarshalJSON() ([]byte, error) {
	return []byte(`"` + t.UTC().Format(timeLayout) + `"`), nil
}

// UnmarshalJSON reads any RFC 3339 timestamp.
func (t *Time) UnmarshalJSON(data []byte) error {
	var text string
	err := json.Unmarshal(data, &text)
	if err != nil {
		return fmt.Errorf("timestamp: %w", err)
	}
	parsed, err := time.Parse(time.RFC3339Nano, text)
	if err != nil {
		return fmt.Errorf("timestamp: %w", err)
	}
	t.Time = parsed.UTC()
	return nil
}

// Optional is a string that is JSON null when empty.
type Optional string

// MarshalJSON writes null for the empty string.
func (o Optional) MarshalJSON() ([]byte, error) {
	if o == "" {
		return []byte("null"), nil
	}
	raw, err := json.Marshal(string(o))
	if err != nil {
		return nil, fmt.Errorf("optional string: %w", err)
	}
	return raw, nil
}

// UnmarshalJSON reads a string or null.
func (o *Optional) UnmarshalJSON(data []byte) error {
	if bytes.Equal(data, []byte("null")) {
		*o = ""
		return nil
	}
	var text string
	err := json.Unmarshal(data, &text)
	if err != nil {
		return fmt.Errorf("optional string: %w", err)
	}
	*o = Optional(text)
	return nil
}

// Page is one HTML file under review.
type Page struct {
	ID         string   `json:"id"`
	File       string   `json:"file"`
	Cwd        string   `json:"cwd"`
	Session    Optional `json:"session"`
	Agent      Optional `json:"agent"`
	Title      string   `json:"title"`
	CreatedAt  Time     `json:"createdAt"`
	UpdatedAt  Time     `json:"updatedAt"`
	ContentKey string   `json:"contentKey,omitempty"`
}

// Anchor is where on the page a comment points, in the overlay's shape.
type Anchor = json.RawMessage

// Place is how a comment's thing is remembered on one state of the page's source. Memory says where in the page's text
// there the thing is, in the overlay's shape. Reading names that text, saved; where it is just what the file of Source
// says, it is not saved, and File is its fingerprint. A place has one of the two.
//
// Stood is for the state it names, while the thing is not surely found there: where it stood, or which of several alike
// its pin is on. A copy of that state has this place in place of the thing's, which it could do nothing with.
type Place struct {
	Source  string          `json:"source"`
	Reading string          `json:"reading,omitempty"`
	File    string          `json:"file,omitempty"`
	Memory  json.RawMessage `json:"memory"`
	Stood   *Place          `json:"stood,omitempty"`
}

// Box is a box in a photo, in shares of the photo.
type Box struct {
	X      float64 `json:"x"`
	Y      float64 `json:"y"`
	Width  float64 `json:"width"`
	Height float64 `json:"height"`
}

// PhotoFacts is what the tab that took a photo tells about it, in the overlay's shape. Width and Height are the size
// of the photographed area in page pixels, Mark is the thing in it and Lines its lines of selected words. IsGap says
// the thing was gone, so the photo is of the place it stood. Says names what the thing itself said, which is the same on
// every screen.
type PhotoFacts struct {
	Width  int    `json:"width"`
	Height int    `json:"height"`
	Mark   Box    `json:"mark"`
	Lines  []Box  `json:"lines,omitempty"`
	IsGap  bool   `json:"isGap,omitempty"`
	Says   string `json:"says"`
	// Source is the state of the page's source photographed. While the page is still in it, nothing has changed.
	Source string `json:"source,omitempty"`
}

// Photo is a picture of the page around a comment's thing as it was at one message. ID names the image.
type Photo struct {
	PhotoFacts

	ID string `json:"id"`
	// IsHeld marks a photo of a state of the page that was never published: it stays on the laptop. A publish of that
	// state clears it.
	IsHeld bool `json:"isHeld,omitempty"`
	// OnCopy is the same thing photographed again on a published state, where it said the same as in a held photo. Links
	// get it in the held one's place.
	OnCopy *Photo `json:"onCopy,omitempty"`
}

// told is the photo links get for this one, or nil.
func (p *Photo) told() *Photo {
	if p == nil || !p.IsHeld {
		return p
	}
	return p.OnCopy
}

func (p *Photo) showsTheSame(other *Photo) bool {
	return p.IsGap == other.IsGap && (p.IsGap || p.Says == other.Says)
}

// Change is a photo of the area of a thread's thing after it changed, and the agent's message that made the change,
// if one of the thread's did.
type Change struct {
	Photo     Photo  `json:"photo"`
	Answer    string `json:"answer,omitempty"`
	CreatedAt Time   `json:"createdAt"`
}

// Comment is a thread's opening comment or one of its replies.
type Comment struct {
	ID          string        `json:"id"`
	PageID      string        `json:"pageId"`
	ParentID    Optional      `json:"parentId"`
	Author      Author        `json:"author"`
	Body        string        `json:"body"`
	Anchor      Anchor        `json:"anchor"`
	Status      CommentStatus `json:"status"`
	Private     bool          `json:"private,omitempty"`
	AskID       string        `json:"askId,omitempty"`
	GuestName   string        `json:"guestName,omitempty"`
	GuestID     string        `json:"guestId,omitempty"`
	Withdrawn   bool          `json:"withdrawn,omitempty"`
	HandoffID   string        `json:"handoffId,omitempty"`
	HandedAt    *Time         `json:"handedAt,omitempty"`
	CreatedAt   Time          `json:"createdAt"`
	SentAt      *Time         `json:"sentAt,omitempty"`
	DeliveredAt *Time         `json:"deliveredAt,omitempty"`
	// UnansweredAt is when the agent's turn that got this ask ended, or its process went away, with no answer.
	UnansweredAt *Time `json:"unansweredAt,omitempty"`
	ResolvedAt   *Time `json:"resolvedAt,omitempty"`
	// Photo and Changes are kept on a thread's first message alone: the photo taken with it, and those taken after each
	// change since, in order. None is ever replaced.
	Photo   *Photo   `json:"photo,omitempty"`
	Changes []Change `json:"changes,omitempty"`
	// Source is the state of the page's source an answer of the agent's was written on: a change photographed on that
	// state may be the answer's.
	Source string `json:"source,omitempty"`
	// IsHeld marks a thread's first comment that was written on a state of the page that the published copy did not
	// have: the thread is not published yet and stays on the laptop. A publish clears it.
	IsHeld bool `json:"isHeld,omitempty"`
}

func (c *Comment) latestPhoto() *Photo {
	if len(c.Changes) == 0 {
		return c.Photo
	}
	return &c.Changes[len(c.Changes)-1].Photo
}

// Photos are all photos of the thread, in order.
func (c *Comment) Photos() []Photo {
	if c.Photo == nil {
		return nil
	}
	photos := []Photo{*c.Photo}
	for _, change := range c.Changes {
		photos = append(photos, change.Photo)
	}
	return photos
}

// ToldPhotos are the photos of the thread that links get: those of published states. A thing that is as it was in the
// one before is no change to them, whatever it was in between. Without the first there is nothing to compare with.
func (c *Comment) ToldPhotos() (first *Photo, changes []Change) {
	first = c.Photo.told()
	latest := first
	if first == nil {
		return nil, nil
	}
	for _, change := range c.Changes {
		photo := change.Photo.told()
		if photo == nil || photo.showsTheSame(latest) {
			continue
		}
		latest = photo
		changes = append(changes, Change{Photo: *photo, Answer: change.Answer, CreatedAt: change.CreatedAt})
	}
	return first, changes
}

// IsReply reports whether the comment answers another one.
func (c *Comment) IsReply() bool { return c.ParentID != "" }

// IsAsk reports whether the comment went to the agent.
func (c *Comment) IsAsk() bool { return c.SentAt != nil }

// Thread is a top-level comment with its replies, oldest first.
type Thread struct {
	Comment

	Replies []Comment `json:"replies"`
}

// Messages is the thread's first comment followed by its replies.
func (t *Thread) Messages() []Comment { return append([]Comment{t.Comment}, t.Replies...) }

// Unanswered reports whether the open thread's newest ask got a turn that ended with no answer, and none of its asks
// waits to go out: the page shows it as No answer, for the owner to ask again. Must match agentOnThread in
// web/overlay/state.js.
func (t *Thread) Unanswered() bool {
	if t.Status == CommentResolved {
		return false
	}
	messages := t.Messages()
	newest := -1
	for i := range messages {
		if !messages[i].IsAsk() {
			continue
		}
		if messages[i].Status == CommentSent {
			return false
		}
		newest = i
	}
	return newest >= 0 && messages[newest].UnansweredAt != nil
}

// Waiting reports whether one of the open thread's asks waits to go to the agent.
func (t *Thread) Waiting() bool {
	return t.Status != CommentResolved && slices.ContainsFunc(t.Messages(), func(message Comment) bool {
		return message.IsAsk() && message.Status == CommentSent
	})
}

// Answered reports whether the agent has replied to the thread's newest ask.
func (t *Thread) Answered() bool {
	newest := ""
	for _, message := range t.Messages() {
		if message.IsAsk() {
			newest = message.ID
		}
	}
	return newest != "" && slices.ContainsFunc(t.Replies, func(reply Comment) bool {
		return reply.Author == AuthorAgent && reply.AskID == newest
	})
}
