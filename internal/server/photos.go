package server

import (
	"bytes"
	"errors"
	"net/http"
	"slices"
	"time"
	"unicode/utf8"

	"github.com/souvikinator/fusen/internal/store"
	"github.com/souvikinator/fusen/web"
)

// codeTaken marks the refusal of a second photo, which the tab that sent it expects: another one was first.
const codeTaken = "taken"

var (
	errTaken    = &httpError{status: http.StatusConflict, code: codeTaken, message: store.ErrPhotoTaken.Error()}
	errBadImage = errorf(http.StatusBadRequest, "a photo must be a WebP or JPEG image")
	errBadPhoto = errorf(http.StatusBadRequest, "the photo's numbers are out of range")
	// errNotAnImage is a saved file that stopped being an image: the server's fault, not the request's.
	errNotAnImage = errors.New("a saved photo is no image")
)

// imageType tells what an image is by its first bytes, if it is a kind fusen keeps.
func imageType(image []byte) (string, bool) {
	switch {
	case len(image) >= 12 && bytes.HasPrefix(image, []byte("RIFF")) && string(image[8:12]) == "WEBP":
		return "image/webp", true
	case bytes.HasPrefix(image, []byte("\xff\xd8\xff")):
		return "image/jpeg", true
	default:
		return "", false
	}
}

func isShare(value float64) bool { return value >= 0 && value <= 1 }

func isBox(box store.Box) bool {
	return isShare(box.X) && isShare(box.Y) && isShare(box.Width) && isShare(box.Height)
}

// checkPhoto checks a photo a tab sent: everything about it comes from the page, which is not trusted.
func checkPhoto(photo *store.NewPhoto) error {
	limits := web.Limits()
	if len(photo.Image) > limits.PhotoKilobytes*1024 {
		return errorf(http.StatusRequestEntityTooLarge, "the photo is too big")
	}
	_, isImage := imageType(photo.Image)
	if !isImage {
		return errBadImage
	}
	isSized := min(photo.Width, photo.Height) >= 1 && max(photo.Width, photo.Height) <= limits.PhotoSide
	isMarked := isBox(photo.Mark) && len(photo.Lines) <= limits.PhotoLines &&
		!slices.ContainsFunc(photo.Lines, func(line store.Box) bool { return !isBox(line) })
	isNamed := max(utf8.RuneCountInString(photo.Shows), utf8.RuneCountInString(photo.Says)) <= limits.PhotoShowsRunes
	if !isSized || !isMarked || !isNamed {
		return errBadPhoto
	}
	return nil
}

// putPhoto keeps the photo the owner's tab took for a message.
func (s *Server) putPhoto(r *http.Request) (any, error) {
	return keepPhoto(r, func(photo store.NewPhoto) error {
		if photo.Source == "" {
			return errBadPhoto
		}
		return s.store.SetPhoto(r.PathValue("page"), r.PathValue("comment"), photo)
	})
}

// postChange keeps a photo the owner's tab took after the thread's thing changed.
func (s *Server) postChange(r *http.Request) (any, error) {
	var change store.NewChange
	err := decode(r, &change)
	if err != nil {
		return nil, err
	}
	err = checkPhoto(&change.NewPhoto)
	if err != nil {
		return nil, err
	}
	if change.After == "" || change.Source == "" {
		return nil, errBadPhoto
	}
	return kept(s.store.AddChange(r.PathValue("page"), r.PathValue("comment"), change))
}

// ofCopy makes a photo a link's tab sent one of the copy the link shows: the tab is not trusted to say. It must match
// ofCopy in web/worker/rules.js (test/rules/guest-photo-source.json).
func ofCopy(photo *store.NewPhoto, source string) { photo.Source = source }

// keepPhoto checks the photo a tab sent and keeps it with keep.
func keepPhoto(r *http.Request, keep func(store.NewPhoto) error) (any, error) {
	var photo store.NewPhoto
	err := decode(r, &photo)
	if err != nil {
		return nil, err
	}
	err = checkPhoto(&photo)
	if err != nil {
		return nil, err
	}
	return kept(keep(photo))
}

// kept answers for a photo given to the store.
func kept(err error) (any, error) {
	if errors.Is(err, store.ErrPhotoTaken) {
		return nil, errTaken
	}
	if err != nil {
		return nil, err
	}
	return map[string]any{"kept": true}, nil
}

// servePhoto serves a photo's image, which never changes: its id is made of what it holds.
func (s *Server) servePhoto(w http.ResponseWriter, r *http.Request) {
	page, err := s.pageOr404(r)
	if err != nil {
		fail(s.log, w, r, err)
		return
	}
	s.sendPhoto(w, r, page.ID)
}

func (s *Server) sendPhoto(w http.ResponseWriter, r *http.Request, pageID string) {
	image, err := s.store.ReadPhoto(pageID, r.PathValue("photo"))
	if err != nil {
		fail(s.log, w, r, err)
		return
	}
	kind, isImage := imageType(image)
	if !isImage {
		fail(s.log, w, r, errNotAnImage)
		return
	}
	w.Header().Set("Content-Type", kind)
	w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
	http.ServeContent(w, r, "", time.Time{}, bytes.NewReader(image))
}
