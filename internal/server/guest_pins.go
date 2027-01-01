package server

import (
	"maps"
	"net/http"
	"slices"

	"github.com/souvikinator/fusen/internal/store"
)

// guestPlaces are the copy's places of the threads a guest sees: all a guest is told about where the pins are.
func (s *Server) guestPlaces(pageID string) map[string]store.Place {
	return placesOf(s.sharedThreads(pageID, false), s.store.CopyPlaces(pageID))
}

// placesOf picks the places of these threads: a link is told of no other.
func placesOf(threads []store.Thread, all map[string]store.Place) map[string]store.Place {
	seen := map[string]store.Place{}
	for _, thread := range threads {
		place, has := all[thread.ID]
		if has {
			seen[thread.ID] = place
		}
	}
	return seen
}

// guestReading serves a reading a guest was told of. Any other holds the text of threads or of states of the page that
// are not for them.
func (s *Server) guestReading(w http.ResponseWriter, r *http.Request) {
	share, err := s.share(r)
	if err != nil {
		fail(s.log, w, r, err)
		return
	}
	places := slices.Collect(maps.Values(s.guestPlaces(share.PageID)))
	if !slices.ContainsFunc(places, func(place store.Place) bool { return place.Reading == r.PathValue("reading") }) {
		fail(s.log, w, r, store.ErrNoReading)
		return
	}
	s.sendReading(w, r, share.PageID)
}

// guestSource serves the page of the copy the link shows, for that copy's source only.
func (s *Server) guestSource(w http.ResponseWriter, r *http.Request) {
	share, err := s.share(r)
	if err != nil {
		fail(s.log, w, r, err)
		return
	}
	version, ok := s.store.LatestVersion(share.PageID)
	if !ok || version.Source != r.PathValue("source") {
		fail(s.log, w, r, store.ErrNoSource)
		return
	}
	html, err := readPageFile(s.store.VersionFile(version))
	if err != nil {
		fail(s.log, w, r, err)
		return
	}
	sendSource(w, r, html)
}

// guestPhoto serves a photo that a message the guest sees has.
func (s *Server) guestPhoto(w http.ResponseWriter, r *http.Request) {
	share, err := s.share(r)
	if err != nil {
		fail(s.log, w, r, err)
		return
	}
	version, ok := s.store.LatestVersion(share.PageID)
	if !ok {
		fail(s.log, w, r, store.ErrNoVersion)
		return
	}
	isNamed := func(message guestComment) bool {
		return message.Photo != nil && message.Photo.ID == r.PathValue("photo")
	}
	threads := s.guestThreads(share.PageID, s.guestID(r), version.Number)
	if !slices.ContainsFunc(threads, func(thread guestThread) bool {
		return isNamed(thread.guestComment) || slices.ContainsFunc(thread.Replies, isNamed)
	}) {
		fail(s.log, w, r, store.ErrNoPhoto)
		return
	}
	s.sendPhoto(w, r, share.PageID)
}

// guestPutPhoto keeps the photo of a thread a guest opened, taken by the guest's tab. It is not charged to the rate
// limits: a photo only follows a comment that was.
func (s *Server) guestPutPhoto(r *http.Request) (any, error) {
	share, viewer, err := s.guestWriter(r)
	if err != nil {
		return nil, err
	}
	return keepPhoto(r, func(photo store.NewPhoto) error {
		return s.store.SetPhotoBy(share.PageID, viewer, r.PathValue("comment"), photo)
	})
}
