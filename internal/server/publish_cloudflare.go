package server

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/souvikinator/fusen/internal/cloudflare"
	"github.com/souvikinator/fusen/internal/overlay"
	"github.com/souvikinator/fusen/internal/sessions"
	"github.com/souvikinator/fusen/internal/store"
	"github.com/souvikinator/fusen/internal/token"
)

type cloudflareTarget struct{ s *Server }

// lostWorker is what a link says when fusen can no longer talk to its Worker: fusen isn't connected to one, or the
// Worker no longer knows fusen.
var lostWorker = notice{
	Text: "fusen lost access to your Worker, so updates and comments don't get through.", Help: helpCloudflare,
}

// noWorker is what a link says when fusen has no Worker to talk to, which err says why.
func noWorker(err error) notice {
	if errors.Is(err, cloudflare.ErrNotConnected) {
		return lostWorker
	}
	return notice{Text: err.Error(), Help: helpCloudflare}
}

func (s *Server) worker() (*cloudflare.Client, error) {
	conn, err := cloudflare.Load(s.cfg.CloudflareFile())
	if err != nil {
		return nil, err
	}
	return cloudflare.NewClient(&conn), nil
}

func (s *Server) cloudflareLinks(*http.Request) (any, error) {
	client, err := s.worker()
	if err != nil {
		return nil, errorf(http.StatusConflict, "%v", err)
	}
	conn, now, links := client.Connection(), time.Now(), []cloudflare.PageLink{}
	for _, record := range s.store.CloudflarePages() {
		page, ok := s.store.Page(record.PageID)
		if ok && onWorker(&record, &conn) && !isExpired(record.ExpiresAt, now) {
			links = append(links, cloudflare.PageLink{PageID: page.ID, Title: page.Title, Link: record.Link})
		}
	}
	return map[string]any{"links": links}, nil
}

func (cloudflareTarget) name() string { return targetCloudflare }

func (t cloudflareTarget) isLive(pageID string) bool {
	record, ok := t.s.store.CloudflareOf(pageID)
	return ok && !isExpired(record.ExpiresAt, time.Now())
}

func (t cloudflareTarget) view(ctx context.Context, pageID string, _ *publishJob) targetView {
	client, err := t.s.worker()
	view := newView(targetCloudflare, err)
	view.NotSetUp = errors.Is(err, cloudflare.ErrNotConnected)
	view.Expires = true
	var conn cloudflare.Connection
	if client != nil {
		conn = client.Connection()
		view.Where = conn.Host()
	}
	record, ok := t.s.store.CloudflareOf(pageID)
	if !ok {
		return view
	}
	// An expired link is off, as an expired wifi link is; turning it on again brings back the same link. A link with
	// a problem says what it is in one line, and the docs say what to do: the fix depends on the cause.
	view.State = stateLive
	switch {
	case isExpired(record.ExpiresAt, time.Now()):
		view.State = stateOff
	case client == nil:
		view.CutOff, view.Warnings = true, append(view.Warnings, noWorker(err))
	case !onWorker(&record, &conn):
		view.CutOff, view.Warnings = true, append(view.Warnings, notice{
			Text: "This link is on another Worker, so updates and comments can't reach it.", Help: helpCloudflare,
		})
	case t.s.cloudSync.stillLost(ctx, client):
		view.CutOff, view.Warnings = true, append(view.Warnings, lostWorker)
	case t.s.cloudSync.isGone(pageID):
		view.State = statePaused
		view.Warnings = append(view.Warnings, notice{Text: "Your Worker no longer has this page.", Help: helpCloudflare})
	}
	view.Link, view.QR = record.Link, qrRows(t.s.log, record.Link)
	if record.Phone != "" {
		view.Phone, view.PhoneQR = record.Phone, qrRows(t.s.log, record.Phone)
	}
	view.Version, view.ExpiresAt = record.Version, record.ExpiresAt
	return view
}

func isExpired(at *store.Time, now time.Time) bool { return at != nil && !now.Before(at.Time) }

func onWorker(record *store.Cloudflare, conn *cloudflare.Connection) bool {
	return conn.URL != "" && strings.HasPrefix(record.Link, conn.URL+"/s/")
}

func (t cloudflareTarget) upload(ctx context.Context, job *publishJob) (func() error, error) {
	client, err := t.s.worker()
	if err != nil {
		return nil, errorf(http.StatusConflict, "%v", err)
	}
	conn := client.Connection()
	record, had := t.s.store.CloudflareOf(job.page.ID)
	if !had {
		record = store.Cloudflare{PageID: job.page.ID, Token: token.New()}
	}
	if !had || isExpired(record.ExpiresAt, time.Now()) {
		record.ExpiresAt = expiryTime(job.expiry)
	}
	record.Link = conn.URL + "/s/" + record.Token + "/"
	record.RenderedBy = t.s.version
	base := "/s/" + record.Token
	shell := t.s.guestShell(&job.page, base)
	page := &cloudflare.Page{
		ID:            job.page.ID,
		Token:         record.Token,
		Title:         job.page.Title,
		Version:       job.number,
		ExpiresAt:     timeOf(record.ExpiresAt),
		Shell:         overlay.ShellHTML(shell),
		Content:       t.s.withProbe(job.html, job.source, job.page.ID, conn.URL),
		ShellPolicy:   overlay.ShellPolicy("'self'", cloudflare.SocketURL(conn.URL)),
		ContentPolicy: guestContentPolicy(conn.URL),
		Threads:       t.s.workerThreads(job.page.ID),
	}
	ctx, wasLive := context.WithoutCancel(ctx), t.isLive(job.page.ID)
	err = client.Put(ctx, page)
	if err != nil {
		return nil, badGateway(err)
	}
	t.s.cloudSync.uploaded(job.page.ID)
	t.s.cloudSync.found(client)
	err = keepLink(t.s.store.SetCloudflare(record), wasLive, func() error { return client.Delete(ctx, job.page.ID) })
	if err != nil {
		return nil, err
	}
	return func() error {
		record.Version = job.number
		return t.s.store.SetCloudflare(record)
	}, nil
}

func (t cloudflareTarget) setExpiry(ctx context.Context, pageID string, at *store.Time) error {
	client, record, err := t.reachable(pageID)
	if err != nil {
		return err
	}
	if isExpired(record.ExpiresAt, time.Now()) {
		return errorf(http.StatusConflict, "this link has expired; turn Cloudflare on again to bring it back")
	}
	err = client.SetExpiry(ctx, pageID, timeOf(at))
	if err != nil {
		return badGateway(err)
	}
	record.ExpiresAt = at
	return t.s.store.SetCloudflare(record)
}

func (t cloudflareTarget) takeDown(ctx context.Context, pageID string) error {
	client, _, err := t.reachable(pageID)
	if err != nil {
		return err
	}
	err = client.Delete(context.WithoutCancel(ctx), pageID)
	if err != nil {
		return badGateway(err)
	}
	return t.s.store.ForgetCloudflare(pageID)
}

func (t cloudflareTarget) reachable(pageID string) (*cloudflare.Client, store.Cloudflare, error) {
	record, ok := t.s.store.CloudflareOf(pageID)
	if !ok {
		return nil, record, errorf(http.StatusNotFound, "this page isn't on Cloudflare")
	}
	client, err := t.s.worker()
	if errors.Is(err, cloudflare.ErrNotConnected) {
		return nil, record, errorf(http.StatusConflict,
			"fusen isn't connected to your Cloudflare Worker, so this link still works. "+
				"Run `fusen connect cloudflare`, then try again.")
	}
	if err != nil {
		return nil, record, err
	}
	conn := client.Connection()
	if !onWorker(&record, &conn) {
		return nil, record, errorf(http.StatusConflict,
			"this link is on another Worker (%s), which fusen isn't connected to, so it still works. "+
				"Connect that one again to change it.", cloudflare.HostOf(record.Link))
	}
	return client, record, nil
}

func timeOf(at *store.Time) *time.Time {
	if at == nil {
		return nil
	}
	return &at.Time
}

func (s *Server) workerThreads(pageID string) []store.Thread {
	record, ok := s.store.CloudflareOf(pageID)
	threads := s.sharedThreads(pageID, ok && record.Phone != "")
	// The Worker can't serve photos yet.
	for i := range threads {
		threads[i].Photo = nil
		for j := range threads[i].Replies {
			threads[i].Replies[j].Photo = nil
		}
	}
	return threads
}

func (s *Server) workerAgent(pageID string) cloudflare.Agent {
	page, ok := s.store.Page(pageID)
	if !ok {
		return cloudflare.Agent{State: sessions.Offline}
	}
	agent := s.agentOf(&page)
	return cloudflare.Agent{State: agent.State, Label: string(agent.Label)}
}

func (s *Server) phoneTarget(r *http.Request) (client *cloudflare.Client, record store.Cloudflare, unlock func(), err error) {
	page, err := s.pageOr404(r)
	if err != nil {
		return nil, record, nil, err
	}
	unlock = s.publishing.lock(page.ID)
	client, record, err = cloudflareTarget{s}.reachable(page.ID)
	if err != nil {
		unlock()
		return nil, record, nil, err
	}
	return client, record, unlock, nil
}

func (s *Server) openOnPhone(r *http.Request) (any, error) {
	client, record, unlock, err := s.phoneTarget(r)
	if err != nil {
		return nil, err
	}
	defer unlock()
	code := token.New()
	sum := sha256.Sum256([]byte(code))
	err = client.SetPhone(context.WithoutCancel(r.Context()), record.PageID, hex.EncodeToString(sum[:]))
	if err != nil {
		return nil, badGateway(err)
	}
	record.Phone = record.Link + "?phone=" + code
	err = s.store.SetCloudflare(record)
	if err != nil {
		return nil, err
	}
	s.tellSharing(record.PageID)
	return map[string]any{"phone": record.Phone, "qr": qrRows(s.log, record.Phone)}, nil
}

func (s *Server) closePhone(r *http.Request) (any, error) {
	client, record, unlock, err := s.phoneTarget(r)
	if err != nil {
		return nil, err
	}
	defer unlock()
	err = client.DropPhone(context.WithoutCancel(r.Context()), record.PageID)
	if err != nil {
		return nil, badGateway(err)
	}
	record.Phone = ""
	err = s.store.SetCloudflare(record)
	if err != nil {
		return nil, err
	}
	s.tellSharing(record.PageID)
	return map[string]any{"phone": ""}, nil
}
