package store

import (
	"errors"
	"fmt"
	"slices"
)

// NewPhoto is a photo as a tab took it.
type NewPhoto struct {
	PhotoFacts

	Image []byte `json:"image"`
}

// NewChange is a photo of a thread's area after a change, as a tab took it: After names the photo it knew as the
// latest, Source the state of the page it took this one on, and Answer the agent's message that made the change.
type NewChange struct {
	NewPhoto

	After  string `json:"after"`
	Source string `json:"source"`
	Answer string `json:"answer,omitempty"`
}

// takesPhoto reports whether the message may have a photo: one that opens a thread.
func (c *Comment) takesPhoto() bool { return !c.Withdrawn && !c.IsReply() }

// AddChange keeps a change of a thread, after the photo it was taken to follow. Another tab, or an earlier request of
// the same one, may have added one meanwhile: the change is then refused.
func (s *Store) AddChange(pageID, commentID string, change NewChange) error {
	return s.write(func(d *state) ([]string, error) {
		comment := d.Comments[commentID]
		switch {
		case comment == nil || comment.PageID != pageID:
			return nil, ErrNoComment
		case !comment.takesPhoto() || comment.Photo == nil:
			return nil, ErrNoPhotoHere
		case comment.latestPhoto().ID != change.After:
			return nil, ErrPhotoTaken
		}
		err := d.mayName(comment, change.Answer)
		if err != nil {
			return nil, err
		}
		id, err := s.layout.writeBlob(pageID, photoBlobs, change.Image)
		if err != nil {
			return nil, err
		}
		comment.Changes = append(comment.Changes, Change{
			Photo: Photo{ID: id, PhotoFacts: change.PhotoFacts}, Answer: change.Answer, Source: change.Source,
			AheadOf: d.copyWithout(pageID, change.Source), CreatedAt: d.now(),
		})
		d.nameChange(comment)
		return []string{pageID}, nil
	})
}

// nameChange gives the thread's newest change the answer that made it. The agent edits the page and then says so, and
// the owner's tab may photograph the edit before or after the answer comes, so this is looked at when either does. The
// change is the answer's when it is of the state the answer was written on, and came since the answer was asked for.
func (d *state) nameChange(root *Comment) {
	if len(root.Changes) == 0 || root.Changes[len(root.Changes)-1].Answer != "" {
		return
	}
	newest := len(root.Changes) - 1
	change := root.Changes[newest]
	asked, answer := d.latestExchange(root)
	if answer == nil || answer.Source != change.Source || change.CreatedAt.Before(asked.Time) ||
		d.mayName(root, answer.ID) != nil {
		return
	}
	// A thread read earlier shares the list.
	root.Changes = slices.Clone(root.Changes)
	root.Changes[newest].Answer = answer.ID
}

// latestExchange is the agent's newest answer in a thread, or nil, and when it was asked for: the time of the first
// message of anyone else since the answer before it.
func (d *state) latestExchange(root *Comment) (asked Time, answer *Comment) {
	thread := d.threadOf(root)
	var waiting *Time
	for _, message := range thread.Messages() {
		switch {
		case message.Author != AuthorAgent:
			if waiting == nil {
				waiting = &message.CreatedAt
			}
		case message.IsReply():
			if waiting != nil {
				asked, waiting = *waiting, nil
			}
			answer = d.Comments[message.ID]
		}
	}
	return asked, answer
}

// mayName checks that a change of the thread may name this message: none, or an answer of the agent's there that no
// change names yet.
func (d *state) mayName(root *Comment, answerID string) error {
	if answerID == "" {
		return nil
	}
	answer := d.Comments[answerID]
	if answer == nil || string(answer.ParentID) != root.ID || answer.Author != AuthorAgent {
		return ErrNoComment
	}
	if slices.ContainsFunc(root.Changes, func(change Change) bool { return change.Answer == answerID }) {
		return ErrPhotoTaken
	}
	return nil
}

// SetPhoto keeps a photo on a message of the page that takes one and has none yet.
func (s *Store) SetPhoto(pageID, commentID string, photo NewPhoto) error {
	return s.attachPhoto(pageID, commentID, photo, func(*Comment) bool { return true })
}

// SetPhotoBy keeps the photo of a thread's first message for whoever wrote that message through a link.
func (s *Store) SetPhotoBy(pageID, guestID, commentID string, photo NewPhoto) error {
	return s.attachPhoto(pageID, commentID, photo, func(c *Comment) bool { return !c.IsReply() && c.GuestID == guestID })
}

func (s *Store) attachPhoto(pageID, commentID string, photo NewPhoto, may func(*Comment) bool) error {
	return s.write(func(d *state) ([]string, error) {
		comment := d.Comments[commentID]
		switch {
		case comment == nil || comment.PageID != pageID || !may(comment):
			return nil, ErrNoComment
		case !comment.takesPhoto():
			return nil, ErrNoPhotoHere
		case comment.Photo != nil:
			return nil, ErrPhotoTaken
		}
		id, err := s.layout.writeBlob(pageID, photoBlobs, photo.Image)
		if err != nil {
			return nil, err
		}
		comment.Photo = &Photo{ID: id, PhotoFacts: photo.PhotoFacts}
		return []string{pageID}, nil
	})
}

// ReadPhoto is the image of a page's photo with this id.
func (s *Store) ReadPhoto(pageID, id string) ([]byte, error) {
	_, exists := s.Page(pageID)
	if !exists {
		return nil, ErrNoPage
	}
	return s.layout.readBlob(pageID, photoBlobs, id, ErrNoPhoto)
}

func (d *state) usedPhotos(pageID string) map[string]bool {
	used := map[string]bool{}
	for _, comment := range d.Comments {
		if comment.PageID != pageID {
			continue
		}
		if comment.Photo != nil {
			used[comment.Photo.ID+photoBlobs.suffix] = true
		}
		for _, change := range comment.Changes {
			used[change.Photo.ID+photoBlobs.suffix] = true
		}
	}
	return used
}

// DropUnusedBlobs removes the page's readings that no place lies in and its sources that no place names, neither on the
// page nor on its copy, and its images that no comment has.
func (s *Store) DropUnusedBlobs(pageID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.data.Pages[pageID] == nil {
		return nil
	}
	err := errors.Join(
		s.layout.dropBlobs(pageID, readingBlobs, s.data.usedReadings(pageID)),
		s.layout.dropBlobs(pageID, photoBlobs, s.data.usedPhotos(pageID)),
		s.layout.dropBlobs(pageID, sourceBlobs, s.data.usedSources(pageID)),
	)
	if err != nil {
		return fmt.Errorf("drop what nothing names: %w", err)
	}
	return nil
}
