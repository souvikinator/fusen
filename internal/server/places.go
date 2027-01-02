package server

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"time"

	"github.com/souvikinator/fusen/internal/store"
	"github.com/souvikinator/fusen/web"
)

type placeRequest struct {
	Source string          `json:"source"`
	Memory json.RawMessage `json:"memory"`
	File   string          `json:"file"`
}

var (
	errHalfPlace  = errorf(http.StatusBadRequest, "a place goes with its reading or names its file")
	errBadPlace   = errorf(http.StatusBadRequest, "a place needs a source and a memory object")
	errBadReading = errorf(http.StatusBadRequest, "a reading must be an array")
)

// placeSent is the place that came with a new comment, if one did.
func placeSent(req *commentRequest) (place *store.NewPlace, err error) {
	if req.Place != nil || !isAbsent(req.Reading) {
		place, err = newPlace(req.Place, req.Reading)
	}
	return place, err
}

// newPlace checks the place a tab sent with a comment, and its reading. Their shape is the overlay's to check, where a
// place is taken in: it may come from anyone on a link.
func newPlace(place *placeRequest, reading json.RawMessage) (*store.NewPlace, error) {
	if place == nil {
		return nil, errHalfPlace
	}
	if place.Source == "" {
		return nil, errBadPlace
	}
	err := checkMemory(place.Memory)
	if err != nil {
		return nil, err
	}
	err = checkContent(reading, place.File)
	if err != nil {
		return nil, err
	}
	return &store.NewPlace{Source: place.Source, Memory: place.Memory, Reading: reading, File: place.File}, nil
}

// checkContent checks what a place lies in: its reading, or the fingerprint of the reading its file gives.
func checkContent(reading json.RawMessage, file string) error {
	switch {
	case isAbsent(reading) == (file == ""):
		return errHalfPlace
	case file == "":
		return checkReading(reading)
	case len(file) > web.Limits().PlaceKilobytes*1024:
		return errorf(http.StatusRequestEntityTooLarge, "the place is too long")
	default:
		return nil
	}
}

// placeOn is the place that came with a new comment on a page, ready to keep.
func (s *Server) placeOn(pageID string, req *commentRequest) (*store.NewPlace, error) {
	place, err := placeSent(req)
	if err != nil {
		return nil, err
	}
	return place, s.readFileFor(pageID, place)
}

// readFileFor gives a place that names its file the page's file, if that is in the place's state now. A file that is
// gone is in no state.
func (s *Server) readFileFor(pageID string, place *store.NewPlace) error {
	if place == nil || place.File == "" {
		return nil
	}
	page, ok := s.store.Page(pageID)
	if !ok {
		return store.ErrNoPage
	}
	html, err := fileInState(page.File, place.Source)
	if errors.Is(err, store.ErrNoSource) {
		return nil
	}
	place.HTML = html
	return err
}

// fileInState is the page's file if it is in the state of source now, and otherwise, or once it is gone, ErrNoSource.
func fileInState(file, source string) ([]byte, error) {
	html, now, err := readSource(file)
	if statusOf(err) == http.StatusNotFound || (err == nil && now != source) {
		return nil, store.ErrNoSource
	}
	return html, err
}

// checkMemory checks how a thing is remembered as far as a server can: that it is an object, and neither too long nor too
// deep to keep.
func checkMemory(memory json.RawMessage) error {
	if len(memory) > web.Limits().PlaceKilobytes*1024 {
		return errorf(http.StatusRequestEntityTooLarge, "the place is too long")
	}
	if !isObject(memory) || !isWithinLevels(web.Limits().PlaceLevels, memory) {
		return errBadPlace
	}
	return nil
}

// isWithinLevels reports whether no list or object of some JSON lies deeper than levels in the others.
func isWithinLevels(levels int, raw json.RawMessage) bool {
	decoder := json.NewDecoder(bytes.NewReader(raw))
	level := 0
	for level <= levels {
		token, err := decoder.Token()
		if err != nil {
			return errors.Is(err, io.EOF)
		}
		switch token {
		case json.Delim('{'), json.Delim('['):
			level++
		case json.Delim('}'), json.Delim(']'):
			level--
		}
	}
	return false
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
	File     string                     `json:"file"`
	Memories map[string]json.RawMessage `json:"memories"`
	// IsStood says that the memories stand in for things the tab does not surely find on Source.
	IsStood bool `json:"isStood"`
}

// putPlaces keeps the places the owner's tab took again, or what stands in for them, if the page's file is still what the
// tab took them on.
func (s *Server) putPlaces(r *http.Request) (any, error) {
	var req placesRequest
	err := decode(r, &req)
	if err != nil {
		return nil, err
	}
	err = checkContent(req.Reading, req.File)
	if err != nil {
		return nil, err
	}
	for _, memory := range req.Memories {
		err = checkMemory(memory)
		if err != nil {
			return nil, err
		}
	}
	page, err := s.pageOr404(r)
	if err != nil {
		return nil, err
	}
	html, source, err := readSource(page.File)
	if err != nil {
		return nil, err
	}
	if req.Source != source {
		return nil, errStale
	}
	taken := &store.NewPlace{Source: source, Reading: req.Reading, File: req.File, HTML: html}
	keep := s.store.SetPlaces
	if req.IsStood {
		keep = s.store.SetStood
	}
	err = keep(page.ID, taken, req.Memories)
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
	s.sendReading(w, r, page.ID)
}

func (s *Server) sendReading(w http.ResponseWriter, r *http.Request, pageID string) {
	data, err := s.store.ReadReading(pageID, r.PathValue("reading"))
	if err != nil {
		fail(s.log, w, r, err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
	http.ServeContent(w, r, "", time.Time{}, bytes.NewReader(data))
}

// serveSource serves the page as it was in a state that places name, or as its file is while that is in the state.
func (s *Server) serveSource(w http.ResponseWriter, r *http.Request) {
	page, err := s.pageOr404(r)
	if err != nil {
		fail(s.log, w, r, err)
		return
	}
	source := r.PathValue("source")
	html, err := s.store.ReadSource(page.ID, source)
	if errors.Is(err, store.ErrNoSource) {
		html, err = fileInState(page.File, source)
	}
	if err != nil {
		fail(s.log, w, r, err)
		return
	}
	sendSource(w, r, html)
}

// sendSource sends a page's HTML as text, which a browser neither runs nor renders. A source never changes.
func sendSource(w http.ResponseWriter, r *http.Request, html []byte) {
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
	http.ServeContent(w, r, "", time.Time{}, bytes.NewReader(html))
}
