package server

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"path/filepath"
	"sync"
	"time"

	"github.com/souvikinator/fusen/internal/config"
	"github.com/souvikinator/fusen/internal/gist"
	"github.com/souvikinator/fusen/internal/login"
	"github.com/souvikinator/fusen/internal/snapshot"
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

func (t *gistTarget) view(ctx context.Context, pageID string, frozen *snapshot.Result) targetView {
	view := newView(targetGist, t.ready())
	published, ok := t.s.store.GistOf(pageID)
	if ok {
		view.State, view.Link = stateLive, published.Link
		view.Version = published.Version
	}
	if frozen == nil || !view.Ready {
		return view
	}
	account, err := t.login(ctx)
	if err != nil {
		view.Ready, view.Reason = false, err.Error()
		return view
	}
	view.Where = "@" + account
	settings, err := t.s.cfg.LoadSettings()
	if err != nil {
		view.Ready, view.Reason = false, err.Error()
		return view
	}
	if settings.Viewer() == config.DefaultGistViewer && frozen.Bytes > gistPreviewLimit {
		view.Warnings = append(view.Warnings, fmt.Sprintf(
			"This copy is %.1f MB. gistpreview.github.io shows only about the first 1 MB, so the gist link would cut it off. "+
				"Host fusen's own viewer (fusen viewer export) to show it whole.", float64(frozen.Bytes)/(1<<20)))
	}
	return view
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
	return func() error {
		return t.s.store.SetGist(store.Gist{
			PageID:   job.page.ID,
			GistID:   published.ID,
			Filename: filename,
			Link:     gist.Link(settings.Viewer(), published.ID),
			Version:  job.number,
		})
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
