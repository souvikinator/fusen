package server

import (
	"context"
	"log/slog"
	"net/http"

	"github.com/skip2/go-qrcode"

	"github.com/souvikinator/fusen/internal/snapshot"
	"github.com/souvikinator/fusen/internal/store"
	"github.com/souvikinator/fusen/internal/token"
)

type wifiTarget struct{ s *Server }

func (wifiTarget) name() string { return targetWifi }

func (t wifiTarget) isLive(pageID string) bool { return len(t.s.sharesHere(pageID)) > 0 }

func (t wifiTarget) view(ctx context.Context, pageID string, _ *snapshot.Result) targetView {
	_, err := t.s.guests.address()
	view := newView(targetWifi, err)
	view.Expires = true
	shares := t.s.sharesHere(pageID)
	if len(shares) > 0 {
		view.State = stateLive
	} else {
		shares = t.s.store.Shares(pageID)
		if len(shares) > 0 {
			view.State = statePaused
			view.Warnings = append(view.Warnings,
				"Paused: this link was made on another network and works only there. Publish to share on this one.")
		}
	}
	if len(shares) == 0 {
		return view
	}
	views, portErr := t.s.shareViews(ctx, shares[:1])
	view.Link, view.QR, view.ExpiresAt = views[0].Link, views[0].QR, views[0].ExpiresAt
	version, ok := t.s.store.LatestVersion(pageID)
	if ok {
		view.Version = version.Number
	}
	if portErr != nil && view.State == stateLive {
		view.Warnings = append(view.Warnings, portErr.Error())
	}
	return view
}

func (t wifiTarget) upload(_ context.Context, job *publishJob) (func() error, error) {
	return func() error {
		if len(t.s.sharesHere(job.page.ID)) == 0 {
			_, err := t.s.newShare(job.page.ID, expiryTime(job.expiry))
			if err != nil {
				return err
			}
		}
		t.s.sharesChanged(job.page.ID)
		return nil
	}, nil
}

func (t wifiTarget) setExpiry(_ context.Context, pageID string, at *store.Time) error {
	shares := t.s.store.Shares(pageID)
	if len(shares) == 0 {
		return errorf(http.StatusNotFound, "this page has no wifi link")
	}
	for i := range shares {
		_, err := t.s.store.SetShareExpiry(shares[i].ID, at)
		if err != nil {
			return err
		}
	}
	t.s.guests.changed()
	return nil
}

func (t wifiTarget) takeDown(_ context.Context, pageID string) error {
	for _, share := range t.s.store.Shares(pageID) {
		_, err := t.s.store.RevokeShare(share.ID)
		if err != nil {
			return err
		}
	}
	t.s.sharesChanged(pageID)
	return nil
}

func (s *Server) sharesChanged(pageID string) {
	s.guests.changed()
	s.hub.publish(guestTopic(pageID), eventReload)
}

func (s *Server) newShare(pageID string, expiresAt *store.Time) (store.Share, error) {
	ip, err := s.guests.address()
	if err != nil {
		return store.Share{}, errorf(http.StatusConflict, "%v", err)
	}
	network, err := networkOf(ip)
	if err != nil {
		return store.Share{}, err
	}
	if network == "" {
		return store.Share{}, errorf(http.StatusConflict, "%v", ErrNoWifi)
	}
	return s.store.CreateShare(pageID, token.New(), network, expiresAt)
}

func (s *Server) sharesHere(pageID string) []store.Share {
	ip, err := s.guests.address()
	if err != nil {
		return nil
	}
	var here []store.Share
	for _, share := range s.store.Shares(pageID) {
		if onNetwork(share.Network, ip) {
			here = append(here, share)
		}
	}
	return here
}

func qrRows(log *slog.Logger, link string) []string {
	code, err := qrcode.New(link, qrcode.Medium)
	if err != nil {
		log.Warn("draw a QR code", "link", link, "err", err)
		return nil
	}
	code.DisableBorder = true
	bitmap := code.Bitmap()
	rows := make([]string, len(bitmap))
	for y, line := range bitmap {
		row := make([]byte, len(line))
		for x, dark := range line {
			row[x] = '0'
			if dark {
				row[x] = '1'
			}
		}
		rows[y] = string(row)
	}
	return rows
}
