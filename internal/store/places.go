package store

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"os"

	"github.com/souvikinator/fusen/internal/inside"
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

// keepNewPlace keeps the place a new comment came with, if it came with one.
func (s *Store) keepNewPlace(d *state, comment *Comment, place *NewPlace) error {
	if place == nil {
		return nil
	}
	memories := map[string]json.RawMessage{comment.ID: place.Memory}
	return s.keepPlaces(d, comment.PageID, place.Source, place.Reading, memories)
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

// publishPlaces makes the places on the page's copy those on the page now.
func (d *state) publishPlaces(pageID string) {
	live, has := d.Places[pageID]
	if !has {
		delete(d.CopyPlaces, pageID)
		return
	}
	d.CopyPlaces[pageID] = maps.Clone(live)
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
	sum, err := hex.DecodeString(id)
	if err != nil || len(sum) != sha256.Size {
		return nil, ErrNoReading
	}
	data, err := inside.ReadFile(s.layout.readingsDir(pageID), readingFileName(id))
	if errors.Is(err, fs.ErrNotExist) {
		return nil, ErrNoReading
	}
	if err != nil {
		return nil, fmt.Errorf("read reading: %w", err)
	}
	return data, nil
}

// DropUnusedReadings removes the page's readings that no place lies in, neither on the page nor on its copy.
func (s *Store) DropUnusedReadings(pageID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	dir := s.layout.readingsDir(pageID)
	if s.data.Pages[pageID] == nil {
		return nil
	}
	entries, err := os.ReadDir(dir)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("read the readings: %w", err)
	}
	used := s.data.usedReadings(pageID)
	var failed error
	for _, entry := range entries {
		if !used[entry.Name()] {
			failed = errors.Join(failed, inside.Remove(dir, entry.Name()))
		}
	}
	return failed
}

// usedReadings are the file names of the readings the page's places lie in.
func (d *state) usedReadings(pageID string) map[string]bool {
	used := map[string]bool{}
	for _, places := range []map[string]Place{d.Places[pageID], d.CopyPlaces[pageID]} {
		for _, place := range places {
			used[readingFileName(place.Reading)] = true
		}
	}
	return used
}
