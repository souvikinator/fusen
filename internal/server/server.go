// Package server serves pages with the comment overlay, keeps threads, and publishes pages.
package server

import (
	"log/slog"
	"sync"
	"time"

	"github.com/souvikinator/fusen/internal/address"
	"github.com/souvikinator/fusen/internal/config"
	"github.com/souvikinator/fusen/internal/gist"
	"github.com/souvikinator/fusen/internal/handoff"
	"github.com/souvikinator/fusen/internal/login"
	"github.com/souvikinator/fusen/internal/presence"
	"github.com/souvikinator/fusen/internal/store"
	"github.com/souvikinator/fusen/internal/watch"
)

const sharesKeptFor = 30 * 24 * time.Hour

// Options configure a Server.
type Options struct {
	Config     config.Config
	Logger     *slog.Logger
	Version    string
	Logins     *login.Logins
	Gist       GistPublisher
	Executable string
	Site       string
	ReleaseKey string
}

// Server holds fusen's state and its HTTP handlers.
type Server struct {
	cfg          config.Config
	log          *slog.Logger
	version      string
	site         string
	executable   string
	releaseKey   string
	key          string
	stopping     chan struct{}
	stopRequests sync.Once
	// isUpdating is set before stopping is closed: fusen stops to come back as another version.
	isUpdating bool

	store    *store.Store
	presence *presence.Tracker
	handoff  *handoff.Handoff
	hub      *hub
	watcher  *watch.Poller

	guests     *guestListener
	limiter    *limiter
	publishing *publishing
	cloudSync  *cloudSync
	updates    *updates
}

// New loads the state and wires the parts together.
func New(opts Options) (*Server, error) {
	logger := opts.Logger
	if logger == nil {
		logger = slog.Default()
	}
	key, err := config.EnsureKey(opts.Config.KeyFile())
	if err != nil {
		return nil, err
	}
	s := &Server{cfg: opts.Config, log: logger, version: opts.Version, site: opts.Site, executable: opts.Executable, releaseKey: opts.ReleaseKey, key: key, hub: newHub(opts.Version), limiter: newLimiter(), stopping: make(chan struct{})}
	logins := opts.Logins
	if logins == nil {
		logins = login.New(opts.Config, nil, func(string) string { return "" })
	}
	gists := opts.Gist
	if gists == nil {
		gists = gist.New(gist.API, logins.Tokens(login.GitHub))
	}
	s.publishing = newPublishing(wifiTarget{s}, cloudflareTarget{s}, &gistTarget{s: s, gist: gists, logins: logins})
	s.cloudSync = newCloudSync(s)
	s.updates = newUpdates(s)
	st, err := store.Open(opts.Config.Home, func(pageID string) {
		s.hub.publish(pageID, eventThreads)
		s.hub.publish(guestTopic(pageID), eventThreads)
	})
	if err != nil {
		return nil, err
	}
	note := st.Recovered()
	if note != "" {
		logger.Warn("state recovered", "what", note)
	}
	s.store = st
	s.presence = presence.New(s.presenceChanged)
	s.handoff = handoff.New(st, s.presence, s.pageURL)
	s.presence.WhenOwnerGone(s.ownerGone)
	s.watcher = watch.New(func(pageID string) { s.hub.publish(pageID, eventReload) })
	s.guests = newGuestListener(opts.Config.GuestPort, logger, s.guestHandler(), st.AllActiveShares, s.networkMoved)
	pruned, err := st.PruneShares(time.Now().Add(-sharesKeptFor))
	if err != nil {
		logger.Warn("prune old links", "err", err)
	} else if pruned > 0 {
		logger.Info("pruned old links", "count", pruned)
	}
	return s, nil
}

func (s *Server) presenceChanged(session string) {
	for _, page := range s.store.PagesOfSession(session) {
		s.hub.publish(page.ID, eventThreads)
	}
	s.cloudSync.changed()
}

// ownerGone marks the asks an agent process left unanswered when it exited.
func (s *Server) ownerGone(session string, owner int) {
	err := s.handoff.OwnerGone(session, owner)
	if err != nil {
		s.log.Error("mark unanswered asks of an agent that went away", "session", session, "err", err)
	}
}

func (s *Server) pageURL(pageID string) string { return address.Base(s.cfg.Port) + pagePath(pageID) }
