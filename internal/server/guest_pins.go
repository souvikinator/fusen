package server

import (
	"maps"
	"net/http"
	"slices"

	"github.com/souvikinator/fusen/internal/store"
)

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

// guestReading serves a reading a guest was told of. Any other may hold text that is not for them.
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

func (s *Server) guestPhoto(w http.ResponseWriter, r *http.Request) {
	share, err := s.share(r)
	if err != nil {
		fail(s.log, w, r, err)
		return
	}
	photo := r.PathValue("photo")
	isNamed := func(thread store.Thread) bool {
		return slices.ContainsFunc(thread.Photos(), func(seen store.Photo) bool { return seen.ID == photo })
	}
	if !slices.ContainsFunc(s.sharedThreads(share.PageID, false), isNamed) {
		fail(s.log, w, r, store.ErrNoPhoto)
		return
	}
	s.sendPhoto(w, r, share.PageID)
}

// guestPutPhoto is not charged to the rate limits: a photo only follows a comment that was.
func (s *Server) guestPutPhoto(r *http.Request) (any, error) {
	share, viewer, err := s.guestWriter(r)
	if err != nil {
		return nil, err
	}
	return keepPhoto(r, func(photo store.NewPhoto) error {
		version, ok := s.store.LatestVersion(share.PageID)
		if !ok {
			return store.ErrNoVersion
		}
		ofCopy(&photo, version.Source)
		return s.store.SetPhotoBy(share.PageID, viewer, r.PathValue("comment"), photo)
	})
}
