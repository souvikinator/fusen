package server

import (
	"context"
	"net/http"

	"github.com/souvikinator/fusen/internal/store"
)

// WifiLinks is what /api/shares answers: the wifi links that are on, and why they have no address when they don't.
type WifiLinks struct {
	Shares  []WifiLink `json:"shares"`
	Warning string     `json:"warning,omitempty"`
}

// A WifiLink is a page's link on the wifi. One that is paused was made on another network, and has no address here.
type WifiLink struct {
	ID        string      `json:"id"`
	PageID    string      `json:"pageId"`
	Title     string      `json:"title"`
	Link      string      `json:"link"`
	CreatedAt store.Time  `json:"createdAt"`
	ExpiresAt *store.Time `json:"expiresAt"`
	Paused    bool        `json:"paused"`
	QR        []string    `json:"qr,omitempty"`
}

func (s *Server) shareViews(ctx context.Context, shares []store.Share) ([]WifiLink, error) {
	base, baseErr := s.guests.reconcile(ctx)
	ip, ipErr := s.guests.address()
	views := make([]WifiLink, 0, len(shares))
	for i := range shares {
		share := &shares[i]
		view := WifiLink{
			ID: share.ID, PageID: share.PageID, CreatedAt: share.CreatedAt, ExpiresAt: share.ExpiresAt,
			Paused: ipErr != nil || !onNetwork(share.Network, ip),
		}
		page, ok := s.store.Page(share.PageID)
		if ok {
			view.Title = page.Title
		}
		if base != "" && !view.Paused {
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
	links := WifiLinks{Shares: views}
	if err != nil {
		links.Warning = err.Error()
	}
	return links, nil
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
