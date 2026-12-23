package server

import (
	"errors"
	"net/http"
	"regexp"

	"github.com/souvikinator/fusen/internal/cloudflare"
	"github.com/souvikinator/fusen/internal/store"
)

var (
	commentIDPattern = regexp.MustCompile(`^c_[0-9a-f]{8}$`)
	guestIDPattern   = regexp.MustCompile(`^[0-9a-f]{16}$`)
	errBadEntry      = errorf(http.StatusBadRequest, "not a guest comment fusen can take")
)

func (s *Server) takeGuestComments(entries []cloudflare.Entry) error {
	for i := range entries {
		entry := &entries[i]
		err := s.takeGuestComment(entry)
		if err == nil {
			continue
		}
		if isUnexpected(err) {
			return err
		}
		s.log.Info("skipped a guest comment from cloudflare", "id", entry.ID, "page", entry.PageID, "why", err)
	}
	return nil
}

func (s *Server) takeGuestComment(entry *cloudflare.Entry) error {
	record, ok := s.store.CloudflareOf(entry.PageID)
	if !ok || !guestIDPattern.MatchString(entry.GuestID) {
		return errBadEntry
	}
	isOwner := entry.Kind != "" || entry.Author == string(store.AuthorUser)
	if isOwner && record.Phone == "" {
		return errBadEntry
	}
	if entry.Kind != "" {
		return s.takePhoneAction(entry)
	}
	return s.takeComment(entry)
}

func (s *Server) takeComment(entry *cloudflare.Entry) error {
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
	return s.addGuestComment(entry)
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

func (s *Server) addGuestComment(entry *cloudflare.Entry) error {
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
	_, err = s.store.AddComment(entry.PageID, comment)
	if errors.Is(err, store.ErrCommentExists) {
		return errBadEntry
	}
	return err
}
