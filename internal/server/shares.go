package server

import (
	"context"
	"net/http"

	"github.com/souvikinator/fusen/internal/store"
)

type shareView struct {
	ID        string      `json:"id"`
	PageID    string      `json:"pageId"`
	Title     string      `json:"title"`
	Link      string      `json:"link"`
	CreatedAt store.Time  `json:"createdAt"`
	ExpiresAt *store.Time `json:"expiresAt"`
	Paused    bool        `json:"paused"`
	QR        []string    `json:"qr,omitempty"`
}

func (s *Server) shareViews(ctx context.Context, shares []store.Share) ([]shareView, error) {
	base, baseErr := s.guests.base(ctx)
	ip, ipErr := s.guests.address()
	views := make([]shareView, 0, len(shares))
	for i := range shares {
		share := &shares[i]
		view := shareView{
			ID: share.ID, PageID: share.PageID, CreatedAt: share.CreatedAt, ExpiresAt: share.ExpiresAt,
			Paused: ipErr != nil || !onNetwork(share.Network, ip),
		}
		page, ok := s.store.Page(share.PageID)
		if ok {
			view.Title = page.Title
		}
		if baseErr == nil && !view.Paused {
			view.Link = base + "/s/" + share.Token + "/"
			view.QR = qrRows(s.log, view.Link)
		}
		views = append(views, view)
	}
	return views, baseErr
}

func (s *Server) handleShares(handle func(pattern string, fn apiFunc)) {
	handle("GET /api/shares", s.listShares)
	handle("DELETE /api/shares/{share}", s.revokeShare)
}

func (s *Server) listShares(r *http.Request) (any, error) {
	views, err := s.shareViews(r.Context(), s.store.AllActiveShares())
	result := map[string]any{"shares": views}
	if err != nil {
		result["warning"] = err.Error()
	}
	return result, nil
}

func (s *Server) revokeShare(r *http.Request) (any, error) {
	revoked, err := s.store.RevokeShare(r.PathValue("share"))
	if err != nil {
		return nil, err
	}
	s.sharesChanged(revoked.PageID)
	s.tellSharing(revoked.PageID)
	return map[string]any{"revoked": revoked.ID}, nil
}
