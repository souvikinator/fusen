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

func placeSent(req *commentRequest) (place *store.NewPlace, err error) {
	if req.Place != nil || !isAbsent(req.Reading) {
		place, err = newPlace(req.Place, req.Reading)
	}
	return place, err
}

// newPlace leaves the shape of a place to the overlay, which checks it where it is taken in: it may come from anyone.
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

func (s *Server) placeOn(pageID string, req *commentRequest) (*store.NewPlace, error) {
	place, err := placeSent(req)
	if err != nil {
		return nil, err
	}
	return place, s.readFileFor(pageID, place)
}

// readFileFor adds the page's file to a place that names one, if the file is in that state now.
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

// fileInState is ErrNoSource for a file in another state, and for one that is gone.
func fileInState(file, source string) ([]byte, error) {
	html, now, err := readSource(file)
	if statusOf(err) == http.StatusNotFound || (err == nil && now != source) {
		return nil, store.ErrNoSource
	}
	return html, err
}

// checkMemory checks as much as a server can tell: that it is an object, neither too long nor too deep to keep.
func checkMemory(memory json.RawMessage) error {
	if len(memory) > web.Limits().PlaceKilobytes*1024 {
		return errorf(http.StatusRequestEntityTooLarge, "the place is too long")
	}
	if !isObject(memory) || !isWithinLevels(web.Limits().PlaceLevels, memory) {
		return errBadPlace
	}
	return nil
}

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

// putPlaces refuses places the tab took on a file that has changed since.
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
