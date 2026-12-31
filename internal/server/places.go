package server

import (
	"bytes"
	"encoding/json"
	"net/http"
	"time"

	"github.com/souvikinator/fusen/internal/store"
	"github.com/souvikinator/fusen/web"
)

type placeRequest struct {
	Source string          `json:"source"`
	Memory json.RawMessage `json:"memory"`
}

var (
	errHalfPlace  = errorf(http.StatusBadRequest, "a place and its reading go together")
	errBadPlace   = errorf(http.StatusBadRequest, "a place needs a source and a memory object")
	errBadReading = errorf(http.StatusBadRequest, "a reading must be an array")
)

// newPlace checks the place a tab sent with a comment, and its reading.
func newPlace(place *placeRequest, reading json.RawMessage) (*store.NewPlace, error) {
	if place == nil || isAbsent(reading) {
		return nil, errHalfPlace
	}
	if place.Source == "" || !isObject(place.Memory) {
		return nil, errBadPlace
	}
	err := checkReading(reading)
	if err != nil {
		return nil, err
	}
	return &store.NewPlace{Source: place.Source, Memory: place.Memory, Reading: reading}, nil
}

func isObject(raw json.RawMessage) bool {
	var object map[string]json.RawMessage
	err := json.Unmarshal(raw, &object)
	return err == nil && object != nil
}

func checkReading(reading json.RawMessage) error {
	if len(reading) > web.Limits().ReadingKilobytes*1024 {
		return errorf(http.StatusRequestEntityTooLarge, "the reading is too long")
	}
	var pieces []json.RawMessage
	err := json.Unmarshal(reading, &pieces)
	if err != nil || pieces == nil {
		return errBadReading
	}
	return nil
}

type placesRequest struct {
	Source   string                     `json:"source"`
	Reading  json.RawMessage            `json:"reading"`
	Memories map[string]json.RawMessage `json:"memories"`
}

// putPlaces keeps the places the owner's tab took again, if the page's file is still what the tab took them on.
func (s *Server) putPlaces(r *http.Request) (any, error) {
	var req placesRequest
	err := decode(r, &req)
	if err != nil {
		return nil, err
	}
	err = checkReading(req.Reading)
	if err != nil {
		return nil, err
	}
	for _, memory := range req.Memories {
		if !isObject(memory) {
			return nil, errBadPlace
		}
	}
	page, err := s.pageOr404(r)
	if err != nil {
		return nil, err
	}
	_, source, err := readSource(page.File)
	if err != nil {
		return nil, err
	}
	if req.Source != source {
		return nil, errStale
	}
	err = s.store.SetPlaces(page.ID, source, req.Reading, req.Memories)
	if err != nil {
		return nil, err
	}
	return map[string]any{"kept": true}, nil
}

// serveReading serves a reading, which never changes: its id is made of what it holds.
func (s *Server) serveReading(w http.ResponseWriter, r *http.Request) {
	page, err := s.pageOr404(r)
	if err != nil {
		fail(s.log, w, r, err)
		return
	}
	data, err := s.store.ReadReading(page.ID, r.PathValue("reading"))
	if err != nil {
		fail(s.log, w, r, err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
	http.ServeContent(w, r, "", time.Time{}, bytes.NewReader(data))
}
