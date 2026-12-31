package store

import (
	"encoding/json"
	"maps"
)

// NewPlace is a comment's thing as a tab remembered it, with the reading it lies in.
type NewPlace struct {
	Source  string
	Memory  json.RawMessage
	Reading []byte
}

// keepPlaces saves a reading and keeps a place in it for each comment of memories, taken on source. A place goes into
// the page's live set, and into its copy's when the copy was packed from the same source.
func (s *Store) keepPlaces(d *state, pageID, source string, reading []byte, memories map[string]json.RawMessage) error {
	id, err := s.layout.writeReading(pageID, reading)
	if err != nil {
		return err
	}
	sets := []map[string]map[string]Place{d.Places}
	latest := d.latestVersion(pageID)
	if latest != nil && latest.Source == source {
		sets = append(sets, d.CopyPlaces)
	}
	for _, set := range sets {
		if set[pageID] == nil {
			set[pageID] = map[string]Place{}
		}
		for commentID, memory := range memories {
			set[pageID][commentID] = Place{Source: source, Reading: id, Memory: memory}
		}
	}
	return nil
}

// keepNewPlace keeps the place a new comment came with, if it came with one. A link shows the copy, so a place of
// another state that came through one is from a tab on an older copy: the comment is then found by its words. On the
// laptop, another state means that the comment is ahead of the copy.
func (s *Store) keepNewPlace(d *state, comment *Comment, place *NewPlace) error {
	if place == nil {
		return nil
	}
	ahead := d.copyWithout(comment.PageID, place.Source)
	if ahead != 0 && comment.GuestID != "" {
		return nil
	}
	comment.AheadOf = ahead
	memories := map[string]json.RawMessage{comment.ID: place.Memory}
	return s.keepPlaces(d, comment.PageID, place.Source, place.Reading, memories)
}

// copyWithout is the number of the page's published copy if that copy does not have this state of the page's source: a
// message written on the state is ahead of it. It is 0 when the copy has the state, there is no copy, or the message
// names no state.
func (d *state) copyWithout(pageID, source string) int {
	latest := d.latestVersion(pageID)
	if source == "" || latest == nil || latest.Source == source {
		return 0
	}
	return latest.Number
}

// A page without places has no set, as in its file.
func (d *state) dropPlace(pageID, commentID string) {
	for _, set := range []map[string]map[string]Place{d.Places, d.CopyPlaces} {
		delete(set[pageID], commentID)
		if len(set[pageID]) == 0 {
			delete(set, pageID)
		}
	}
}

// placesOn are the places a copy of this state of the page has: those taken on it. A link is told no other, since the
// reading of another state holds text the copy may not have.
func (d *state) placesOn(pageID, source string) map[string]Place {
	places := map[string]Place{}
	for commentID, place := range d.Places[pageID] {
		if place.Source == source {
			places[commentID] = place
		}
	}
	return places
}

// publishPlaces makes the places on the page's copy those of the state the copy was packed from.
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

// SetPlaces keeps the places a tab took again, all in one reading. An id that opens no thread of this page is skipped:
// the thread may have been deleted meanwhile.
func (s *Store) SetPlaces(pageID, source string, reading []byte, memories map[string]json.RawMessage) error {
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
		return []string{pageID}, s.keepPlaces(d, pageID, source, reading, roots)
	})
}

// Places returns the places of a page's comments on the page as its file is now, by comment id.
func (s *Store) Places(pageID string) map[string]Place {
	return s.placesIn(func(d *state) map[string]map[string]Place { return d.Places }, pageID)
}

// CopyPlaces returns the places of a page's comments on its published copy, by comment id.
func (s *Store) CopyPlaces(pageID string) map[string]Place {
	return s.placesIn(func(d *state) map[string]map[string]Place { return d.CopyPlaces }, pageID)
}

func (s *Store) placesIn(set func(*state) map[string]map[string]Place, pageID string) map[string]Place {
	s.mu.Lock()
	defer s.mu.Unlock()
	places := map[string]Place{}
	maps.Copy(places, set(&s.data)[pageID])
	return places
}

// ReadReading is the reading of a page with this id.
func (s *Store) ReadReading(pageID, id string) ([]byte, error) {
	_, exists := s.Page(pageID)
	if !exists {
		return nil, ErrNoPage
	}
	return s.layout.readBlob(pageID, readingBlobs, id, ErrNoReading)
}

// usedReadings are the file names of the readings the page's places lie in.
func (d *state) usedReadings(pageID string) map[string]bool {
	used := map[string]bool{}
	for _, places := range []map[string]Place{d.Places[pageID], d.CopyPlaces[pageID]} {
		for _, place := range places {
			used[place.Reading+readingBlobs.suffix] = true
		}
	}
	return used
}
