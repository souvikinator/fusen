package store

import (
	"encoding/json"
	"errors"
	"maps"
)

// NewPlace is a comment's thing as a tab remembered it, with the reading it lies in, or with File where the file of
// Source gives that reading. HTML is the page's file, if that is in the state of Source now.
type NewPlace struct {
	Source  string
	Memory  json.RawMessage
	Reading []byte
	File    string
	HTML    []byte
}

type pagePlaces map[string]map[string]Place

func (p pagePlaces) put(pageID, commentID string, place Place) {
	if p[pageID] == nil {
		p[pageID] = map[string]Place{}
	}
	p[pageID][commentID] = place
}

// keepPlaces puts each place into the page's live set, and into its copy's when the copy was packed from the same
// source.
func (s *Store) keepPlaces(d *state, pageID string, taken *NewPlace, memories map[string]json.RawMessage) error {
	place := Place{Source: taken.Source, File: taken.File}
	var err error
	if taken.File == "" {
		place.Reading, err = s.layout.writeReading(pageID, taken.Reading)
	} else {
		err = s.keepSource(d, pageID, taken)
	}
	if err != nil {
		return err
	}
	isCopys := d.isPublished(pageID, taken.Source)
	for commentID, memory := range memories {
		place.Memory = memory
		d.Places.put(pageID, commentID, place)
		if isCopys {
			d.CopyPlaces.put(pageID, commentID, place)
		}
	}
	return nil
}

// keepStood keeps what stands in for the things of memories on the state of taken, beside their places on other states. A
// comment without such a place is skipped: its thing was surely found.
func (s *Store) keepStood(d *state, pageID string, taken *NewPlace, memories map[string]json.RawMessage) error {
	stood := Place{Source: taken.Source, File: taken.File}
	if taken.File == "" {
		var err error
		stood.Reading, err = s.layout.writeReading(pageID, taken.Reading)
		if err != nil {
			return err
		}
	}
	isCopys := d.isPublished(pageID, taken.Source)
	for commentID, memory := range memories {
		place, isPlaced := d.Places[pageID][commentID]
		if !isPlaced || place.Source == taken.Source {
			continue
		}
		beside := stood
		beside.Memory = memory
		place.Stood = &beside
		d.Places.put(pageID, commentID, place)
		if isCopys {
			d.CopyPlaces.put(pageID, commentID, beside)
		}
	}
	return nil
}

// keepSource keeps the page as it was in the state of a place's source, once: from the page's file if that is in the
// state, else from the published copy of it.
func (s *Store) keepSource(d *state, pageID string, taken *NewPlace) error {
	_, err := s.layout.readBlob(pageID, sourceBlobs, taken.Source)
	if !errors.Is(err, ErrNoSource) {
		return err
	}
	html := taken.HTML
	if html == nil {
		if !d.isPublished(pageID, taken.Source) {
			return ErrNoSource
		}
		html, err = s.ReadVersion(*d.latestVersion(pageID))
		if err != nil {
			return err
		}
	}
	return s.layout.writeOnce(pageID, sourceBlobs, taken.Source, html)
}

// keepNewPlace keeps a comment from a link without its place when that names a file fusen doesn't have: the comment
// is not sent again.
func (s *Store) keepNewPlace(d *state, comment *Comment, place *NewPlace) error {
	if place == nil {
		return nil
	}
	memories := map[string]json.RawMessage{comment.ID: place.Memory}
	err := s.keepPlaces(d, comment.PageID, place, memories)
	if errors.Is(err, ErrNoSource) && comment.GuestID != "" {
		return nil
	}
	return err
}

// isAheadOfCopy is false for a message that names no state.
func (d *state) isAheadOfCopy(pageID, source string) bool {
	return source != "" && d.latestVersion(pageID) != nil && !d.isPublished(pageID, source)
}

// A page without places has no set, as in its file.
func (d *state) dropPlace(pageID, commentID string) {
	for _, set := range []pagePlaces{d.Places, d.CopyPlaces} {
		delete(set[pageID], commentID)
		if len(set[pageID]) == 0 {
			delete(set, pageID)
		}
	}
}

// placesOn are the places a copy of this state of the page has: those taken on it, and what stands in for things not surely
// found there. A thing the owner's tab did not see on it, like one on another screen of the page, keeps the place the copy
// before had, if that comes with its reading: links have that text already. They are told of no other state, which may
// never have been published.
func (d *state) placesOn(pageID, source string) map[string]Place {
	places := map[string]Place{}
	for commentID, place := range d.CopyPlaces[pageID] {
		if place.Reading != "" {
			places[commentID] = place
		}
	}
	for commentID, place := range d.Places[pageID] {
		switch {
		case place.Source == source:
			place.Stood = nil
			places[commentID] = place
		case place.Stood != nil && place.Stood.Source == source:
			places[commentID] = *place.Stood
		}
	}
	return places
}

func (d *state) publishPlaces(pageID, source string) {
	places := d.placesOn(pageID, source)
	if len(places) == 0 {
		delete(d.CopyPlaces, pageID)
		return
	}
	d.CopyPlaces[pageID] = places
}

// PlacesOn returns the places a copy of this state of the page has, by comment id.
func (s *Store) PlacesOn(pageID, source string) map[string]Place {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.data.placesOn(pageID, source)
}

// SetPlaces keeps the places a tab took again, all in one reading: that of taken, whose Memory is not used. An id that
// opens no thread of this page is skipped: the thread may have been deleted meanwhile.
func (s *Store) SetPlaces(pageID string, taken *NewPlace, memories map[string]json.RawMessage) error {
	return s.setOnThreads(pageID, taken, memories, s.keepPlaces)
}

// SetStood keeps where a tab found that things it does not find stood, as SetPlaces keeps those it finds.
func (s *Store) SetStood(pageID string, taken *NewPlace, memories map[string]json.RawMessage) error {
	return s.setOnThreads(pageID, taken, memories, s.keepStood)
}

func (s *Store) setOnThreads(
	pageID string, taken *NewPlace, memories map[string]json.RawMessage,
	keep func(*state, string, *NewPlace, map[string]json.RawMessage) error,
) error {
	return s.write(func(d *state) ([]string, error) {
		if d.Pages[pageID] == nil {
			return nil, ErrNoPage
		}
		roots := map[string]json.RawMessage{}
		for id, memory := range memories {
			comment := d.Comments[id]
			if comment != nil && comment.PageID == pageID && !comment.IsReply() {
				roots[id] = memory
			}
		}
		if len(roots) == 0 {
			return nil, nil
		}
		return []string{pageID}, keep(d, pageID, taken, roots)
	})
}

// Places returns the places of a page's comments on the page as its file is now, by comment id.
func (s *Store) Places(pageID string) map[string]Place {
	return s.placesIn(func(d *state) pagePlaces { return d.Places }, pageID)
}

// CopyPlaces returns the places of a page's comments on its published copy, by comment id.
func (s *Store) CopyPlaces(pageID string) map[string]Place {
	return s.placesIn(func(d *state) pagePlaces { return d.CopyPlaces }, pageID)
}

func (s *Store) placesIn(set func(*state) pagePlaces, pageID string) map[string]Place {
	s.mu.Lock()
	defer s.mu.Unlock()
	places := map[string]Place{}
	maps.Copy(places, set(&s.data)[pageID])
	return places
}

// ReadReading is the reading of a page with this id.
func (s *Store) ReadReading(pageID, id string) ([]byte, error) {
	return s.readBlob(pageID, readingBlobs, id)
}

// ReadSource is the page as it was in the state of source, if a place had it kept.
func (s *Store) ReadSource(pageID, source string) ([]byte, error) {
	return s.readBlob(pageID, sourceBlobs, source)
}

func (d *state) usedSources(pageID string) map[string]bool {
	used := map[string]bool{}
	for _, places := range []map[string]Place{d.Places[pageID], d.CopyPlaces[pageID]} {
		for _, place := range places {
			if place.File != "" {
				used[place.Source+sourceBlobs.suffix] = true
			}
		}
	}
	return used
}

func (d *state) usedReadings(pageID string) map[string]bool {
	used := map[string]bool{}
	for _, places := range []map[string]Place{d.Places[pageID], d.CopyPlaces[pageID]} {
		for _, place := range places {
			used[place.Reading+readingBlobs.suffix] = true
			if place.Stood != nil {
				used[place.Stood.Reading+readingBlobs.suffix] = true
			}
		}
	}
	return used
}
