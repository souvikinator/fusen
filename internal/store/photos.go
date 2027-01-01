package store

import (
	"errors"
	"fmt"
)

// NewPhoto is a photo as a tab took it.
type NewPhoto struct {
	PhotoFacts

	Image []byte `json:"image"`
}

// takesPhoto reports whether the message may have a photo: one that opens a thread, or an answer of the agent's.
func (c *Comment) takesPhoto() bool { return !c.Withdrawn && (!c.IsReply() || c.Author == AuthorAgent) }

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
		if comment.PageID == pageID && comment.Photo != nil {
			used[comment.Photo.ID+photoBlobs.suffix] = true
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
