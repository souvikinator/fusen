package server

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"net/http"
	"path/filepath"
	"slices"
	"sync"
	"time"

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

// A target is a place a page is published. Its view says what the Share panel shows for it; out is the copy about to
// go there, to check against, or nil when nothing is about to go out. An upload saves the link of the copy it sent
// before it returns, so that every copy people can open is one the owner can turn off; record then says which version
// the place shows, once that version is saved.
type target interface {
	name() string
	isLive(pageID string) bool
	view(ctx context.Context, pageID string, out *publishJob) targetView
	upload(ctx context.Context, job *publishJob) (record func() error, err error)
	setExpiry(ctx context.Context, pageID string, at *store.Time) error
	takeDown(ctx context.Context, pageID string) error
}

type targetView struct {
	Name    string `json:"name"`
	Expires bool   `json:"expires"`
	Ready   bool   `json:"ready"`
	Reason  string `json:"reason,omitempty"`
	// NotSetUp says the place isn't ready because nobody connected it, which Share says in its own words.
	NotSetUp bool `json:"notSetUp,omitempty"`
	// CutOff says no update reaches the place's link until the problem in Warnings is fixed, so Share doesn't offer
	// publishing again as the way to bring it up to date.
	CutOff    bool        `json:"cutOff,omitempty"`
	State     string      `json:"state"`
	Link      string      `json:"link,omitempty"`
	QR        []string    `json:"qr,omitempty"`
	Version   int         `json:"version,omitempty"`
	ExpiresAt *store.Time `json:"expiresAt,omitempty"`
	Where     string      `json:"where,omitempty"`
	Warnings  []notice    `json:"warnings"`
	// AddressChanged says a live wifi link now has another address than the one shared before.
	AddressChanged bool     `json:"addressChanged,omitempty"`
	Phone          string   `json:"phone,omitempty"`
	PhoneQR        []string `json:"phoneQr,omitempty"`
}

// A notice is a line Share shows under a place. Help, when set, names the docs section that says more, and Share
// links it as Learn more; the overlay keeps the sections' addresses (HELP in web/overlay/share.js).
type notice struct {
	Text string `json:"text"`
	Help string `json:"help,omitempty"`
}

// The docs sections notices point to.
const (
	helpCloudflare = "cloudflare-problem"
	helpBigPages   = "big-pages"
)

func newView(name string, ready error) targetView {
	view := targetView{Name: name, Ready: ready == nil, State: stateOff, Warnings: []notice{}}
	if ready != nil {
		view.Reason = ready.Error()
	}
	return view
}

// A publishJob is a copy of a page on its way out. out is the version it already is, or nil for a new one. source is
// the state of the page's source it is served as. inlined
// and skipped say what packing put in and left out; a version shared again was packed before, so they are empty.
type publishJob struct {
	page     store.Page
	html     []byte
	checksum string
	source   string
	// fileCheck is the check of the file of source, as the copy carries it, or empty.
	fileCheck string
	secrets   []string
	inlined   []string
	skipped   []string
	number    int
	expiry    time.Duration
	out       *store.Version
	// isUpdate says the author publishes the page as it is now, rather than turning a place on with the copy there is.
	isUpdate bool
}

// copyFor is the copy a publish sends. Turning a place on shares the latest version, so every place shows the same
// copy; only a page that has none yet, or an update, packs the page as it is now.
func (s *Server) copyFor(page *store.Page, asked []string) (*publishJob, error) {
	latest := s.latestVersion(page.ID)
	if len(asked) > 0 && latest != nil {
		return s.jobOf(page, latest)
	}
	frozen, err := buildSnapshot(page)
	if err != nil {
		return nil, err
	}
	return s.newJob(page, &frozen), nil
}

func (s *Server) newJob(page *store.Page, frozen *snapshot.Result) *publishJob {
	out := s.publishedAs(page.ID, frozen.Checksum)
	source, fileCheck := frozen.Source, ""
	if out != nil {
		source, fileCheck = out.Source, out.FileCheck
	}
	return &publishJob{
		page: *page, html: frozen.HTML, checksum: frozen.Checksum, source: source, fileCheck: fileCheck, secrets: frozen.Secrets,
		inlined: frozen.Inlined, skipped: frozen.Skipped, number: s.numberFor(page.ID, out), out: out,
	}
}

func (s *Server) jobOf(page *store.Page, version *store.Version) (*publishJob, error) {
	content, err := s.store.ReadVersion(*version)
	if err != nil {
		return nil, fmt.Errorf("page %s: %w", page.ID, err)
	}
	secrets := version.Secrets
	if secrets == nil {
		secrets = []string{}
	}
	return &publishJob{
		page: *page, html: content, checksum: version.Checksum, source: version.Source, fileCheck: version.FileCheck,
		secrets: secrets,
		inlined: []string{}, skipped: []string{}, number: version.Number, out: version,
	}, nil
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

// pageLocks has one lock for each page.
type pageLocks struct {
	mu    sync.Mutex
	pages map[string]*sync.Mutex
}

func (p *pageLocks) lock(pageID string) (unlock func()) {
	p.mu.Lock()
	if p.pages == nil {
		p.pages = map[string]*sync.Mutex{}
	}
	page, ok := p.pages[pageID]
	if !ok {
		page = &sync.Mutex{}
		p.pages[pageID] = page
	}
	p.mu.Unlock()
	page.Lock()
	return page.Unlock
}

// lockAll locks several pages. Only one caller at a time may hold more than one, or two could wait for each other.
func (p *pageLocks) lockAll(pageIDs []string) (unlock func()) {
	unlocks := make([]func(), 0, len(pageIDs))
	for _, pageID := range pageIDs {
		unlocks = append(unlocks, p.lock(pageID))
	}
	return func() {
		for _, each := range unlocks {
			each()
		}
	}
}

type publishing struct {
	pageLocks

	targets []target
}

func newPublishing(targets ...target) *publishing { return &publishing{targets: targets} }

func (p *publishing) live(pageID string) []string {
	live := []string{}
	for _, place := range p.targets {
		if place.isLive(pageID) {
			live = append(live, place.name())
		}
	}
	return live
}

func (p *publishing) views(ctx context.Context, pageID string, out *publishJob) []targetView {
	views := make([]targetView, 0, len(p.targets))
	for _, place := range p.targets {
		views = append(views, place.view(ctx, pageID, out))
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
	handle("POST /api/pages/{page}/publish/preview", s.previewPublish)
	handle("POST /api/pages/{page}/publish", s.publish)
	handle("PATCH /api/pages/{page}/publish/{target}", s.changeExpiry)
	handle("DELETE /api/pages/{page}/publish/{target}", s.takeDown)
	handle("GET /api/cloudflare/links", s.cloudflareLinks)
	handle("POST /api/pages/{page}/phone", s.openOnPhone)
	handle("DELETE /api/pages/{page}/phone", s.closePhone)
	s.handleShares(handle)
}

// A sharingView is all the owner's tabs know about where a page is published. Nothing else sent to them says it.
type sharingView struct {
	Version *store.Version `json:"version"`
	// Changed says whether the page differs from the copy people see. It is null while nobody sees one, and when fusen
	// couldn't tell, which Unchecked then gives the reason for.
	Changed   *bool        `json:"changed"`
	Unchecked string       `json:"unchecked,omitempty"`
	Targets   []targetView `json:"targets"`
}

func (s *Server) sharingState(r *http.Request) (any, error) {
	page, err := s.pageOr404(r)
	if err != nil {
		return nil, err
	}
	view := sharingView{Version: s.latestVersion(page.ID), Targets: s.publishing.views(r.Context(), page.ID, nil)}
	isLive := slices.ContainsFunc(view.Targets, func(place targetView) bool { return place.State == stateLive })
	if !isLive || view.Version == nil || view.Version.Checksum == "" {
		return view, nil
	}
	// A page that can't be packed still has places to turn off, so this doesn't fail the whole answer.
	frozen, err := buildSnapshot(&page)
	if err != nil {
		s.log.Warn("compare with the published version", "page", page.ID, "err", err)
		view.Unchecked = messageOf(err)
		return view, nil
	}
	changed := frozen.Checksum != view.Version.Checksum
	view.Changed = &changed
	return view, nil
}

// tellSharing tells the owner's tabs that the page is shared differently now, so they ask for it again.
func (s *Server) tellSharing(pageID string) { s.hub.publish(pageID, eventSharing) }

func (s *Server) latestVersion(pageID string) *store.Version {
	version, ok := s.store.LatestVersion(pageID)
	if ok {
		return &version
	}
	return nil
}

// A preview says what a publish to the same places would send, for the owner to check first.
type preview struct {
	Checksum string       `json:"checksum"`
	Secrets  []string     `json:"secrets"`
	Targets  []targetView `json:"targets"`
	Version  int          `json:"version"`
	// File is the name a downloaded copy is saved under.
	File string `json:"file"`
}

func (s *Server) previewPublish(r *http.Request) (any, error) {
	var req struct {
		To []string `json:"to"`
	}
	err := decode(r, &req)
	if err != nil {
		return nil, err
	}
	page, err := s.pageOr404(r)
	if err != nil {
		return nil, err
	}
	out, err := s.copyFor(&page, req.To)
	if err != nil {
		return nil, err
	}
	return preview{
		Checksum: out.checksum, Secrets: out.secrets, Targets: s.publishing.views(r.Context(), page.ID, out),
		Version: out.number, File: filepath.Base(page.File),
	}, nil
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
	// FileCheck is the check of the state the tab shows. It is missing where the tab could not make one.
	FileCheck *fileCheck `json:"fileCheck"`
}

// A fileCheck is the fingerprint of the reading the file of a state of the page's source gives.
type fileCheck struct {
	Source string `json:"source"`
	File   string `json:"file"`
}

// take keeps the check with a copy that is new and packed from the state it was made of. A version that is out already
// keeps what it has.
func (j *publishJob) take(check *fileCheck) {
	if j.out == nil && check != nil && check.Source == j.source {
		j.fileCheck = check.File
	}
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
	job, err := s.copyFor(&page, req.To)
	if err != nil {
		return nil, err
	}
	if req.Checksum != job.checksum {
		return nil, errStale
	}
	job.expiry = expiry
	job.isUpdate = len(req.To) == 0
	job.take(req.FileCheck)
	targets, err := s.publishTargets(r.Context(), job, req.To)
	if err != nil {
		return nil, err
	}
	sent, err := s.deliver(r.Context(), job, targets)
	// A place can be on now even if the publish failed after its upload.
	s.tellSharing(page.ID)
	if err != nil {
		return nil, err
	}
	return map[string]any{
		versionKey: sent.version, "missed": sent.missed, "inlined": job.inlined, "skipped": job.skipped,
		"targets": s.publishing.views(r.Context(), page.ID, nil),
	}, nil
}

// publishTargets is where a job goes: the places asked for when turning places on, and otherwise every place that is
// on and shows people another version. That is all of them for a new version, and only those that missed it when the
// latest one goes out again.
func (s *Server) publishTargets(ctx context.Context, job *publishJob, asked []string) ([]target, error) {
	if len(asked) > 0 {
		return s.askedTargets(ctx, job, asked)
	}
	targets := make([]target, 0, len(s.publishing.targets))
	isShared := false
	for _, place := range s.publishing.targets {
		view := place.view(ctx, job.page.ID, nil)
		if view.State != stateLive {
			continue
		}
		isShared = true
		if view.Version != job.number {
			targets = append(targets, place)
		}
	}
	if !isShared {
		return nil, errorf(http.StatusBadRequest, "choose where to publish")
	}
	return targets, nil
}

func (s *Server) askedTargets(ctx context.Context, job *publishJob, asked []string) ([]target, error) {
	for _, name := range asked {
		_, err := s.publishing.target(name)
		if err != nil {
			return nil, err
		}
	}
	targets := make([]target, 0, len(asked))
	for _, place := range s.publishing.targets {
		if !slices.Contains(asked, place.name()) {
			continue
		}
		view := place.view(ctx, job.page.ID, job)
		if !view.Ready {
			// The panel shows this under the place it asked for, so the reason stands alone.
			return nil, errorf(http.StatusConflict, "%s", view.Reason)
		}
		targets = append(targets, place)
	}
	return targets, nil
}

// A missedPlace is a place that didn't take a version other places took, and why.
type missedPlace struct {
	Name   string `json:"name"`
	Reason string `json:"reason"`
}

// A delivery is the version that went out, and the places that are still without it.
type delivery struct {
	version store.Version
	missed  []missedPlace
}

// deliver sends a job to its targets and keeps what went out. One place that fails holds back no other: people already
// see the job where it arrived, so it is the version from then on. A job that arrived nowhere is no version.
func (s *Server) deliver(ctx context.Context, job *publishJob, targets []target) (delivery, error) {
	records, missed, err := s.uploadTo(ctx, job, targets)
	if err != nil {
		return delivery{}, err
	}
	version, err := s.versionOf(job)
	if err != nil {
		return delivery{}, err
	}
	var failed error
	for _, record := range records {
		failed = errors.Join(failed, record())
	}
	if failed != nil {
		return delivery{}, failed
	}
	return delivery{version: version, missed: missed}, nil
}

// uploadTo sends a job to its targets and returns how to record each place that took it, and the places that didn't.
// It fails when there were targets and none took it.
func (s *Server) uploadTo(ctx context.Context, job *publishJob, targets []target) ([]func() error, []missedPlace, error) {
	records, missed := make([]func() error, 0, len(targets)), []missedPlace{}
	var failed error
	for _, place := range targets {
		record, err := place.upload(ctx, job)
		if err != nil {
			s.log.Warn("publish", "page", job.page.ID, "place", place.name(), "err", err)
			missed = append(missed, missedPlace{Name: place.name(), Reason: messageOf(err)})
			failed = errors.Join(failed, err)
			continue
		}
		records = append(records, record)
	}
	if failed != nil && len(records) == 0 {
		return nil, nil, failed
	}
	return records, missed, nil
}

// keepLink says how saving the link of a copy that just went out ended. When it couldn't be saved and fusen doesn't
// know the copy from an earlier publish, the copy is taken back, because the owner could never turn it off.
func keepLink(saving error, isKnown bool, takeBack func() error) error {
	if saving == nil || isKnown {
		return saving
	}
	return errors.Join(saving, takeBack())
}

// versionOf is the version a job that arrived is from now on. An update also publishes the threads that waited for it:
// a new version does that as it is saved, and an unchanged page keeps its version.
func (s *Server) versionOf(job *publishJob) (store.Version, error) {
	if job.out != nil && job.isUpdate {
		return *job.out, s.store.ReleaseHeld(job.page.ID)
	}
	if job.out != nil {
		return *job.out, nil
	}
	return s.saveVersion(store.NewVersion{
		PageID: job.page.ID, HTML: job.html, Checksum: job.checksum, Source: job.source, FileCheck: job.fileCheck,
		Secrets: job.secrets,
	})
}

func (s *Server) saveVersion(next store.NewVersion) (store.Version, error) {
	version, leftover, err := s.store.AddVersion(next)
	if err != nil {
		return store.Version{}, err
	}
	if leftover != nil {
		s.log.Warn("remove old version", "err", leftover)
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
	s.tellSharing(page.ID)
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
	s.tellSharing(page.ID)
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
