package server

import (
	"context"
	"errors"
	"net/http"
	"path/filepath"
	"sync"
	"time"

	"github.com/souvikinator/fusen/internal/config"
	"github.com/souvikinator/fusen/internal/gist"
	"github.com/souvikinator/fusen/internal/login"
	"github.com/souvikinator/fusen/internal/store"
)

const (
	gistTimeout      = 90 * time.Second
	accountTTL       = 2 * time.Minute
	accountTimeout   = 5 * time.Second
	gistPreviewLimit = 900_000
)

var (
	errAccountSlow = errors.New("GitHub didn't say in time which account fusen is logged in as; check your network and try again")
	errNoGitHub    = errors.New("publishing to a gist needs a GitHub login: run `fusen connect gist`")
)

// GistPublisher publishes pages as gists.
type GistPublisher interface {
	Account(ctx context.Context) (string, error)
	Publish(ctx context.Context, req *gist.Request) (gist.Published, error)
	Delete(ctx context.Context, id string) error
}

type gistTarget struct {
	s      *Server
	gist   GistPublisher
	logins *login.Logins

	mu        sync.Mutex
	account   string
	accountAt time.Time
}

func (*gistTarget) name() string { return targetGist }

func (t *gistTarget) isLive(pageID string) bool {
	_, ok := t.s.store.GistOf(pageID)
	return ok
}

func (t *gistTarget) view(ctx context.Context, pageID string, out *publishJob) targetView {
	notReady := t.ready()
	view := newView(targetGist, notReady)
	view.NotSetUp = errors.Is(notReady, errNoGitHub)
	published, ok := t.s.store.GistOf(pageID)
	if ok {
		view.State, view.Link = stateLive, published.Link
		view.Version = published.Version
	}
	if !view.Ready {
		if ok {
			view.CutOff, view.Warnings = true, append(view.Warnings, lostGitHub(notReady))
		}
		return view
	}
	if out != nil {
		account, err := t.login(ctx)
		if err != nil {
			view.Ready, view.Reason = false, err.Error()
			return view
		}
		view.Where = "@" + account
	}
	size, known := t.copySize(pageID, out, published.Version)
	if !known {
		return view
	}
	settings, err := t.s.cfg.LoadSettings()
	if err != nil {
		view.Ready, view.Reason = false, err.Error()
		return view
	}
	if settings.Viewer() == config.DefaultGistViewer && size > gistPreviewLimit {
		view.Warnings = append(view.Warnings, notice{Text: "Too big for the gist viewer, which cuts it off.", Help: helpBigPages})
	}
	return view
}

// copySize is how big the gist's copy is: the copy about to go out, or else the one the gist has, when that is the
// version fusen keeps (the latest). known is false when there is neither.
func (t *gistTarget) copySize(pageID string, out *publishJob, gistVersion int) (size int, known bool) {
	if out != nil {
		return len(out.html), true
	}
	latest, ok := t.s.store.LatestVersion(pageID)
	if !ok || latest.Number != gistVersion {
		return 0, false
	}
	return int(latest.Bytes), true
}

// lostGitHub is what a gist that is on says when fusen can no longer change it.
func lostGitHub(err error) notice {
	if errors.Is(err, errNoGitHub) {
		return notice{Text: "fusen lost access to GitHub, so updates don't reach this gist. Run `fusen connect gist`."}
	}
	return notice{Text: err.Error()}
}

func (t *gistTarget) ready() error {
	connected, err := t.logins.Connected(login.GitHub)
	if err != nil {
		return err
	}
	if !connected {
		return errNoGitHub
	}
	return nil
}

func (t *gistTarget) login(ctx context.Context) (string, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.account != "" && time.Since(t.accountAt) < accountTTL {
		return t.account, nil
	}
	ctx, cancel := context.WithTimeout(ctx, accountTimeout)
	defer cancel()
	account, err := t.gist.Account(ctx)
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return "", errAccountSlow
	}
	if err != nil {
		return "", err
	}
	t.account, t.accountAt = account, time.Now()
	return account, nil
}

func (t *gistTarget) upload(ctx context.Context, job *publishJob) (func() error, error) {
	settings, err := t.s.cfg.LoadSettings()
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), gistTimeout)
	defer cancel()
	previous, _ := t.s.store.GistOf(job.page.ID)
	filename := gistFilename(&job.page)
	published, err := t.gist.Publish(ctx, &gist.Request{
		ID:          previous.GistID,
		Filename:    filename,
		OldFilename: previous.Filename,
		Description: "fusen: " + job.page.Title,
		HTML:        job.html,
	})
	if err != nil {
		return nil, badGateway(err)
	}
	record := store.Gist{
		PageID:   job.page.ID,
		GistID:   published.ID,
		Filename: filename,
		Link:     gist.Link(settings.Viewer(), published.ID),
		Version:  previous.Version,
	}
	isKnown := published.ID == previous.GistID
	err = keepLink(t.s.store.SetGist(record), isKnown, func() error { return t.gist.Delete(ctx, published.ID) })
	if err != nil {
		return nil, err
	}
	return func() error {
		record.Version = job.number
		return t.s.store.SetGist(record)
	}, nil
}

var errNoExpiry = errorf(http.StatusBadRequest, "links here don't expire")

func (*gistTarget) setExpiry(context.Context, string, *store.Time) error { return errNoExpiry }

func (t *gistTarget) takeDown(ctx context.Context, pageID string) error {
	published, ok := t.s.store.GistOf(pageID)
	if !ok {
		return errorf(http.StatusNotFound, "this page has no gist")
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), gistTimeout)
	defer cancel()
	err := t.gist.Delete(ctx, published.GistID)
	if err != nil {
		return badGateway(err)
	}
	return t.s.store.ForgetGist(pageID)
}

func gistFilename(page *store.Page) string {
	name := filepath.Base(page.File)
	ext := filepath.Ext(name)
	if ext != ".html" && ext != ".htm" {
		name += ".html"
	}
	return name
}
