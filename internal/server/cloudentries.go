package server

import (
	"context"
	"errors"
	"net/http"
	"regexp"

	"github.com/souvikinator/fusen/internal/cloudflare"
	"github.com/souvikinator/fusen/internal/store"
)

// entryPhoto is the kind of an entry that is the photo of the comment it targets.
const entryPhoto = "photo"

var (
	commentIDPattern = regexp.MustCompile(`^c_[0-9a-f]{8}$`)
	guestIDPattern   = regexp.MustCompile(`^[0-9a-f]{16}$`)
	errBadEntry      = errorf(http.StatusBadRequest, "not a guest comment fusen can take")
)

func (s *Server) takeGuestComments(ctx context.Context, client *cloudflare.Client, entries []cloudflare.Entry) error {
	for i := range entries {
		entry := &entries[i]
		err := s.takeGuestComment(ctx, client, entry)
		if err == nil {
			continue
		}
		if isUnexpected(err) {
			return err
		}
		s.log.Info("skipped a guest comment, or its photo, from cloudflare", "id", entry.ID, "page", entry.PageID, "why", err)
	}
	return nil
}

func (s *Server) takeGuestComment(ctx context.Context, client *cloudflare.Client, entry *cloudflare.Entry) error {
	record, ok := s.store.CloudflareOf(entry.PageID)
	if !ok || !guestIDPattern.MatchString(entry.GuestID) {
		return errBadEntry
	}
	if entry.Kind == entryPhoto {
		return s.takePhoto(ctx, client, entry)
	}
	isOwner := entry.Kind != "" || entry.Author == string(store.AuthorUser)
	if isOwner && record.Phone == "" {
		return errBadEntry
	}
	if entry.Kind != "" {
		return s.takePhoneAction(entry)
	}
	return s.takeComment(ctx, client, entry)
}

func (s *Server) takeComment(ctx context.Context, client *cloudflare.Client, entry *cloudflare.Entry) error {
	if !commentIDPattern.MatchString(entry.ID) {
		return errBadEntry
	}
	existing, exists := s.store.Comment(entry.ID)
	if exists && (existing.PageID != entry.PageID || existing.GuestID != entry.GuestID) {
		return errBadEntry
	}
	if entry.Deleted {
		if !exists {
			return nil
		}
		return s.store.DeleteCommentBy(entry.PageID, entry.GuestID, entry.ID)
	}
	if exists {
		return nil
	}
	return s.addGuestComment(ctx, client, entry)
}

// takePhoto keeps the photo that followed a comment through the link. It is an entry of its own, so it gives a photo
// to a comment fusen has and never brings back one fusen deleted.
func (s *Server) takePhoto(ctx context.Context, client *cloudflare.Client, entry *cloudflare.Entry) error {
	if entry.Photo == nil {
		return errBadEntry
	}
	image, err := fetchBlob(ctx, client, entry.PageID, cloudflare.BlobPhotos, entry.Photo.ID)
	if err != nil {
		return err
	}
	photo := store.NewPhoto{PhotoFacts: entry.Photo.PhotoFacts, Image: image}
	err = checkPhoto(&photo)
	if err != nil {
		return err
	}
	err = s.store.SetPhotoBy(entry.PageID, entry.GuestID, entry.Target, photo)
	// The Worker says an entry again until fusen has told it that it took it.
	if errors.Is(err, store.ErrPhotoTaken) {
		return nil
	}
	return err
}

// entryPlace is the place that came with a comment on the Worker. One that can't be had is left out, and the comment
// is then found by its words.
func (s *Server) entryPlace(ctx context.Context, client *cloudflare.Client, entry *cloudflare.Entry) (sent *store.NewPlace, err error) {
	if entry.Place == nil {
		return sent, nil
	}
	reading, err := s.entryReading(ctx, client, entry)
	if err == nil {
		sent, err = newPlace(&placeRequest{Source: entry.Place.Source, Memory: entry.Place.Memory, File: entry.Place.File}, reading)
	}
	if err == nil {
		err = s.readFileFor(entry.PageID, sent)
	}
	if err != nil && !isUnexpected(err) {
		s.log.Info("skipped the place of a guest comment from cloudflare", "id", entry.ID, "page", entry.PageID, "why", err)
		sent, err = nil, nil
	}
	return sent, err
}

// entryReading is the reading an entry's place names; a place that names its file has none.
func (s *Server) entryReading(ctx context.Context, client *cloudflare.Client, entry *cloudflare.Entry) ([]byte, error) {
	if entry.Place.File != "" {
		return nil, nil
	}
	reading, err := s.store.ReadReading(entry.PageID, entry.Place.Reading)
	if errors.Is(err, store.ErrNoReading) {
		return fetchBlob(ctx, client, entry.PageID, cloudflare.BlobReadings, entry.Place.Reading)
	}
	return reading, err
}

func (s *Server) takePhoneAction(entry *cloudflare.Entry) error {
	act, ok := commentActions[entry.Kind]
	target, found := s.store.Comment(entry.Target)
	if !ok || !found || target.PageID != entry.PageID {
		return errBadEntry
	}
	_, err := act(s.store, entry.PageID, target.ID)
	return err
}

func (s *Server) checkGuestLimits(entry *cloudflare.Entry) error {
	limits, err := s.pageLimits()
	if err != nil {
		return err
	}
	return s.mayGuestComment(place{pageID: entry.PageID, parentID: entry.ParentID, guestID: entry.GuestID}, limits, s.isPrivate)
}

func (s *Server) addGuestComment(ctx context.Context, client *cloudflare.Client, entry *cloudflare.Entry) error {
	isPlaceholder := entry.Withdrawn && entry.Author == string(store.AuthorGuest)
	text := ""
	if !isPlaceholder {
		var err error
		text, err = guestText(entry.Body)
		if err != nil {
			return err
		}
	}
	anchor, err := guestAnchor(entry.Anchor)
	if err != nil {
		return err
	}
	comment := store.NewComment{
		ID: entry.ID, CreatedAt: store.Time{Time: entry.CreatedAt},
		Body: text, Anchor: anchor, ParentID: entry.ParentID,
		Author: store.AuthorGuest, GuestName: guestName(entry.GuestName), GuestID: entry.GuestID,
		Withdrawn: isPlaceholder,
	}
	if entry.Author == string(store.AuthorUser) {
		comment.Author, comment.GuestName = store.AuthorUser, ""
		comment.Ask, comment.Private = entry.Ask, entry.Ask && entry.Private
	} else {
		err = s.checkGuestLimits(entry)
		if err != nil {
			return err
		}
	}
	comment.Place, err = s.entryPlace(ctx, client, entry)
	if err != nil {
		return err
	}
	_, err = s.store.AddComment(entry.PageID, comment)
	if errors.Is(err, store.ErrCommentExists) {
		return errBadEntry
	}
	return err
}
