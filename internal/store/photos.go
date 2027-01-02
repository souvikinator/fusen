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
// latest.
type NewChange struct {
	NewPhoto

	After string `json:"after"`
}

// takesPhoto reports whether the message may have a photo: one that opens a thread.
func (c *Comment) takesPhoto() bool { return !c.Withdrawn && !c.IsReply() }

// AddChange keeps a change of a thread, after the photo it was taken to follow. Another tab, or an earlier request of
// the same one, may have added one meanwhile: the change is then refused. Where that photo is held and the thing is as it
// was in it, this is no change but what links get in its place.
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
		id, err := s.layout.writeBlob(pageID, photoBlobs, change.Image)
		if err != nil {
			return nil, err
		}
		photo := Photo{ID: id, PhotoFacts: change.PhotoFacts, IsHeld: !d.isPublished(pageID, change.Source)}
		latest := comment.latestPhoto()
		if latest.IsHeld && !photo.IsHeld && photo.showsTheSame(latest) {
			if latest.OnCopy != nil {
				return nil, ErrPhotoTaken
			}
			comment.changeLatestPhoto(func(held *Photo) { held.OnCopy = &photo })
			return []string{pageID}, nil
		}
		comment.Changes = append(comment.Changes, Change{Photo: photo, CreatedAt: d.now()})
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
	if answer == nil || answer.Source != change.Photo.Source || change.CreatedAt.Before(asked.Time) ||
		slices.ContainsFunc(root.Changes, func(named Change) bool { return named.Answer == answer.ID }) {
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

// changeLatestPhoto changes the thread's latest photo. A thread read earlier shares it, so that one is left as it is.
func (c *Comment) changeLatestPhoto(change func(*Photo)) {
	if len(c.Changes) == 0 {
		photo := *c.Photo
		change(&photo)
		c.Photo = &photo
		return
	}
	c.Changes = slices.Clone(c.Changes)
	change(&c.Changes[len(c.Changes)-1].Photo)
}

// isPublished reports whether the page's published copy was made of this state of its source.
func (d *state) isPublished(pageID, source string) bool {
	latest := d.latestVersion(pageID)
	return latest != nil && latest.Source == source
}

// releasePhotos publishes the page's photos of this state of its source.
func (d *state) releasePhotos(pageID, source string) {
	release := func(photo Photo) Photo {
		if photo.Source == source {
			photo.IsHeld, photo.OnCopy = false, nil
		}
		return photo
	}
	for _, comment := range d.Comments {
		if comment.PageID != pageID || comment.Photo == nil {
			continue
		}
		first := release(*comment.Photo)
		comment.Photo = &first
		comment.Changes = slices.Clone(comment.Changes)
		for i := range comment.Changes {
			comment.Changes[i].Photo = release(comment.Changes[i].Photo)
		}
	}
}

// SetPhoto keeps the photo the owner's tab took for a message of the page that takes one and has none yet.
func (s *Store) SetPhoto(pageID, commentID string, photo NewPhoto) error {
	return s.write(func(d *state) ([]string, error) {
		return s.attachPhoto(d.Comments[commentID], pageID, photo, !d.isPublished(pageID, photo.Source))
	})
}

// SetPhotoBy keeps the photo of a thread's first message for whoever wrote that message through a link. It is of the copy
// that link showed.
func (s *Store) SetPhotoBy(pageID, guestID, commentID string, photo NewPhoto) error {
	return s.write(func(d *state) ([]string, error) {
		comment := d.Comments[commentID]
		if comment != nil && (comment.IsReply() || comment.GuestID != guestID) {
			return nil, ErrNoComment
		}
		return s.attachPhoto(comment, pageID, photo, false)
	})
}

func (s *Store) attachPhoto(comment *Comment, pageID string, photo NewPhoto, isHeld bool) ([]string, error) {
	switch {
	case comment == nil || comment.PageID != pageID:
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
	comment.Photo = &Photo{ID: id, PhotoFacts: photo.PhotoFacts, IsHeld: isHeld}
	return []string{pageID}, nil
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
	use := func(photo *Photo) {
		for ; photo != nil; photo = photo.OnCopy {
			used[photo.ID+photoBlobs.suffix] = true
		}
	}
	for _, comment := range d.Comments {
		if comment.PageID != pageID {
			continue
		}
		use(comment.Photo)
		for i := range comment.Changes {
			use(&comment.Changes[i].Photo)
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
