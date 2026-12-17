package server

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"time"

	"github.com/souvikinator/fusen/internal/inside"
	"github.com/souvikinator/fusen/internal/safefile"
	"github.com/souvikinator/fusen/internal/snapshot"
	"github.com/souvikinator/fusen/internal/store"
)

const (
	targetWifi       = "wifi"
	targetCloudflare = "cloudflare"
	targetGist       = "gist"
)

const (
	stateOff    = "off"
	stateLive   = "live"
	statePaused = "paused"
)

var expiries = map[string]time.Duration{
	"1d":    24 * time.Hour,
	"7d":    7 * 24 * time.Hour,
	"30d":   30 * 24 * time.Hour,
	"never": 0,
}

const defaultExpiry = "7d"

var errBadExpiry = errorf(http.StatusBadRequest, "expires must be 1d, 7d, 30d or never")

func expiryOf(text string) (time.Duration, error) {
	expiry, ok := expiries[text]
	if !ok {
		return 0, errBadExpiry
	}
	return expiry, nil
}

func expiryTime(expiry time.Duration) *store.Time {
	if expiry <= 0 {
		return nil
	}
	at := store.Time{Time: time.Now().Add(expiry).UTC().Truncate(time.Millisecond)}
	return &at
}

type target interface {
	name() string
	isLive(pageID string) bool
	view(ctx context.Context, pageID string, frozen *snapshot.Result) targetView
	upload(ctx context.Context, job *publishJob) (record func() error, err error)
	setExpiry(ctx context.Context, pageID string, at *store.Time) error
	takeDown(ctx context.Context, pageID string) error
}

type targetView struct {
	Name      string      `json:"name"`
	Expires   bool        `json:"expires"`
	Ready     bool        `json:"ready"`
	Reason    string      `json:"reason,omitempty"`
	NotSetUp  bool        `json:"notSetUp,omitempty"`
	State     string      `json:"state"`
	Link      string      `json:"link,omitempty"`
	QR        []string    `json:"qr,omitempty"`
	Version   int         `json:"version,omitempty"`
	ExpiresAt *store.Time `json:"expiresAt,omitempty"`
	Where     string      `json:"where,omitempty"`
	Warnings  []string    `json:"warnings"`
	Phone     string      `json:"phone,omitempty"`
	PhoneQR   []string    `json:"phoneQr,omitempty"`
}

func newView(name string, ready error) targetView {
	view := targetView{Name: name, Ready: ready == nil, State: stateOff, Warnings: []string{}}
	if ready != nil {
		view.Reason = ready.Error()
	}
	return view
}

type publishJob struct {
	page     store.Page
	html     []byte
	checksum string
	number   int
	expiry   time.Duration
	out      *store.Version
}

func (s *Server) newJob(page *store.Page, frozen *snapshot.Result, expiry time.Duration) *publishJob {
	out := s.publishedAs(page.ID, frozen.Checksum)
	return &publishJob{
		page: *page, html: frozen.HTML, checksum: frozen.Checksum, number: s.numberFor(page.ID, out), expiry: expiry, out: out,
	}
}

func (s *Server) publishedAs(pageID, checksum string) *store.Version {
	latest := s.latestVersion(pageID)
	if latest == nil || latest.Checksum != checksum {
		return nil
	}
	return latest
}

func (s *Server) numberFor(pageID string, out *store.Version) int {
	if out != nil {
		return out.Number
	}
	return s.store.NextVersion(pageID)
}

type publishing struct {
	targets []target

	mu    sync.Mutex
	pages map[string]*sync.Mutex
}

func newPublishing(targets ...target) *publishing {
	return &publishing{targets: targets, pages: map[string]*sync.Mutex{}}
}

func (p *publishing) lock(pageID string) (unlock func()) {
	p.mu.Lock()
	page, ok := p.pages[pageID]
	if !ok {
		page = &sync.Mutex{}
		p.pages[pageID] = page
	}
	p.mu.Unlock()
	page.Lock()
	return page.Unlock
}

func (p *publishing) live(pageID string) []string {
	live := []string{}
	for _, place := range p.targets {
		if place.isLive(pageID) {
			live = append(live, place.name())
		}
	}
	return live
}

func (p *publishing) views(ctx context.Context, pageID string, frozen *snapshot.Result) []targetView {
	views := make([]targetView, 0, len(p.targets))
	for _, place := range p.targets {
		views = append(views, place.view(ctx, pageID, frozen))
	}
	return views
}

func (p *publishing) target(name string) (target, error) {
	i := slices.IndexFunc(p.targets, func(place target) bool { return place.name() == name })
	if i < 0 {
		return nil, errorf(http.StatusNotFound, "no such place to publish: %q", name)
	}
	return p.targets[i], nil
}

func (s *Server) handlePublishing(mux *http.ServeMux) {
	handle := func(pattern string, fn apiFunc) { mux.Handle(pattern, api(s.log, fn)) }
	handle("GET /api/pages/{page}/sharing", s.sharingState)
	handle("GET /api/pages/{page}/published", s.publishedState)
	handle("POST /api/pages/{page}/publish/preview", s.previewPublish)
	handle("POST /api/pages/{page}/publish", s.publish)
	handle("PATCH /api/pages/{page}/publish/{target}", s.changeExpiry)
	handle("DELETE /api/pages/{page}/publish/{target}", s.takeDown)
	handle("GET /api/cloudflare/links", s.cloudflareLinks)
	handle("POST /api/pages/{page}/phone", s.openOnPhone)
	handle("DELETE /api/pages/{page}/phone", s.closePhone)
	s.handleShares(handle)
}

func (s *Server) sharingState(r *http.Request) (any, error) {
	page, err := s.pageOr404(r)
	if err != nil {
		return nil, err
	}
	return map[string]any{versionKey: s.latestVersion(page.ID), "targets": s.publishing.views(r.Context(), page.ID, nil)}, nil
}

func (s *Server) publishedState(r *http.Request) (any, error) {
	page, err := s.pageOr404(r)
	if err != nil {
		return nil, err
	}
	latest := s.latestVersion(page.ID)
	if latest == nil || latest.Checksum == "" {
		return map[string]any{"changed": nil}, nil
	}
	frozen, err := buildSnapshot(&page)
	if err != nil {
		return nil, err
	}
	return map[string]any{"changed": frozen.Checksum != latest.Checksum}, nil
}

func (s *Server) latestVersion(pageID string) *store.Version {
	version, err := s.store.LatestVersion(pageID)
	if err == nil {
		return &version
	}
	return nil
}

type preview struct {
	snapshot.Result

	Targets []targetView `json:"targets"`
	Version int          `json:"version"`
}

func (s *Server) previewPublish(r *http.Request) (any, error) {
	page, err := s.pageOr404(r)
	if err != nil {
		return nil, err
	}
	frozen, err := buildSnapshot(&page)
	if err != nil {
		return nil, err
	}
	number := s.numberFor(page.ID, s.publishedAs(page.ID, frozen.Checksum))
	return preview{Result: frozen, Targets: s.publishing.views(r.Context(), page.ID, &frozen), Version: number}, nil
}

func buildSnapshot(page *store.Page) (snapshot.Result, error) {
	frozen, err := snapshot.Build(page.File)
	if errors.Is(err, snapshot.ErrTooBig) {
		return snapshot.Result{}, errorf(http.StatusRequestEntityTooLarge, "%v", err)
	}
	if err != nil {
		return snapshot.Result{}, err
	}
	return frozen, nil
}

type publishRequest struct {
	Checksum string   `json:"checksum"`
	To       []string `json:"to"`
	Expires  string   `json:"expires"`
}

func (s *Server) publish(r *http.Request) (any, error) {
	var req publishRequest
	err := decode(r, &req)
	if err != nil {
		return nil, err
	}
	page, err := s.pageOr404(r)
	if err != nil {
		return nil, err
	}
	expiry, err := expiryOf(cmp.Or(req.Expires, defaultExpiry))
	if err != nil {
		return nil, err
	}
	unlock := s.publishing.lock(page.ID)
	defer unlock()
	frozen, err := buildSnapshot(&page)
	if err != nil {
		return nil, err
	}
	if req.Checksum == "" || req.Checksum != frozen.Checksum {
		return nil, errorf(http.StatusConflict, "the page changed since you looked; check what goes out again")
	}
	job := s.newJob(&page, &frozen, expiry)
	targets, err := s.publishTargets(r.Context(), job, req.To, &frozen)
	if err != nil {
		return nil, err
	}
	version, err := s.deliver(r.Context(), job, targets)
	if err != nil {
		return nil, err
	}
	return map[string]any{
		versionKey: version, "inlined": frozen.Inlined, "skipped": frozen.Skipped,
		"targets": s.publishing.views(r.Context(), page.ID, nil),
	}, nil
}

func (s *Server) publishTargets(ctx context.Context, job *publishJob, asked []string, frozen *snapshot.Result) ([]target, error) {
	for _, name := range asked {
		_, err := s.publishing.target(name)
		if err != nil {
			return nil, err
		}
	}
	targets := make([]target, 0, len(s.publishing.targets))
	reached := false
	for _, place := range s.publishing.targets {
		view := place.view(ctx, job.page.ID, frozen)
		wanted := slices.Contains(asked, view.Name)
		isLive := view.State == stateLive
		reached = reached || wanted || isLive
		if !wanted && (!isLive || job.out != nil) {
			continue
		}
		err := whyNot(&view, wanted)
		if err != nil {
			return nil, err
		}
		targets = append(targets, place)
	}
	if !reached {
		return nil, errorf(http.StatusBadRequest, "choose where to publish")
	}
	return targets, nil
}

func whyNot(view *targetView, wanted bool) error {
	switch {
	case view.Ready:
		return nil
	case wanted:
		return errorf(http.StatusConflict, "%s: %s", view.Name, view.Reason)
	default:
		return errorf(http.StatusConflict,
			"the page is live on %s, which can't take a new version now (%s); fix that or turn that link off, then publish again",
			view.Name, view.Reason)
	}
}

func (s *Server) deliver(ctx context.Context, job *publishJob, targets []target) (store.Version, error) {
	records := make([]func() error, 0, len(targets))
	for _, place := range targets {
		record, err := place.upload(ctx, job)
		if err != nil {
			return store.Version{}, err
		}
		records = append(records, record)
	}
	version, err := s.versionOf(job)
	if err != nil {
		return store.Version{}, err
	}
	var failed error
	for _, record := range records {
		failed = errors.Join(failed, record())
	}
	if failed != nil {
		return store.Version{}, failed
	}
	return version, nil
}

func (s *Server) versionOf(job *publishJob) (store.Version, error) {
	if job.out != nil {
		return *job.out, nil
	}
	return s.saveVersion(job.page.ID, job.html, job.checksum)
}

func (s *Server) saveVersion(pageID string, html []byte, checksum string) (store.Version, error) {
	versions := s.cfg.VersionsDir()
	err := inside.MkdirAll(versions, pageID, safefile.PrivateDir)
	if err != nil {
		return store.Version{}, fmt.Errorf("save version: %w", err)
	}
	file, err := os.CreateTemp(filepath.Join(versions, pageID), "v-*.html")
	if err != nil {
		return store.Version{}, fmt.Errorf("save version: %w", err)
	}
	_, writeErr := file.Write(html)
	syncErr := file.Sync()
	closeErr := file.Close()
	joined := errors.Join(writeErr, syncErr, closeErr)
	if joined != nil {
		return store.Version{}, fmt.Errorf("save version: %w", errors.Join(joined, inside.Remove(versions, file.Name())))
	}
	version, replaced, err := s.store.AddVersion(store.Version{PageID: pageID, File: file.Name(), Bytes: int64(len(html)), Checksum: checksum})
	if err != nil {
		return store.Version{}, errors.Join(err, inside.Remove(versions, file.Name()))
	}
	for _, old := range replaced {
		err := inside.Remove(versions, old)
		if err != nil {
			s.log.Warn("remove old version", "file", old, "err", err)
		}
	}
	return version, nil
}

func (s *Server) changeExpiry(r *http.Request) (any, error) {
	var req struct {
		Expires string `json:"expires"`
	}
	err := decode(r, &req)
	if err != nil {
		return nil, err
	}
	page, place, err := s.pageAndTarget(r)
	if err != nil {
		return nil, err
	}
	expiry, err := expiryOf(req.Expires)
	if err != nil {
		return nil, err
	}
	unlock := s.publishing.lock(page.ID)
	defer unlock()
	err = place.setExpiry(r.Context(), page.ID, expiryTime(expiry))
	if err != nil {
		return nil, err
	}
	return place.view(r.Context(), page.ID, nil), nil
}

func (s *Server) takeDown(r *http.Request) (any, error) {
	page, place, err := s.pageAndTarget(r)
	if err != nil {
		return nil, err
	}
	unlock := s.publishing.lock(page.ID)
	defer unlock()
	err = place.takeDown(r.Context(), page.ID)
	if err != nil {
		return nil, err
	}
	return place.view(r.Context(), page.ID, nil), nil
}

func (s *Server) pageAndTarget(r *http.Request) (store.Page, target, error) {
	page, err := s.pageOr404(r)
	if err != nil {
		return store.Page{}, nil, err
	}
	place, err := s.publishing.target(r.PathValue("target"))
	return page, place, err
}

var errNoExpiry = errorf(http.StatusBadRequest, "links here don't expire")
