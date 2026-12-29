package server

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"strconv"
	"sync"
	"time"
)

const (
	readHeaderTimeout = 10 * time.Second
	idleTimeout       = 2 * time.Minute
	shutdownGrace     = 2 * time.Second
)

func newHTTPServer(log *slog.Logger, handler http.Handler) *http.Server {
	return &http.Server{
		Handler:           handler,
		ErrorLog:          slog.NewLogLogger(log.Handler(), slog.LevelError),
		ReadHeaderTimeout: readHeaderTimeout,
		IdleTimeout:       idleTimeout,
	}
}

// ListenAndServe runs fusen on 127.0.0.1 at the configured ports until ctx ends.
func (s *Server) ListenAndServe(ctx context.Context) error {
	owner, err := listenLoopback(ctx, s.cfg.Port)
	if err != nil {
		return fmt.Errorf("%w (is fusen already running?)", err)
	}
	content, err := listenLoopback(ctx, s.cfg.ContentPort)
	if err != nil {
		_ = owner.Close()
		return fmt.Errorf("%w (set FUSEN_CONTENT_PORT to use another port)", err)
	}
	return s.Serve(ctx, owner, content)
}

func listenLoopback(ctx context.Context, port int) (net.Listener, error) {
	address := net.JoinHostPort("127.0.0.1", strconv.Itoa(port))
	listener, err := (&net.ListenConfig{}).Listen(ctx, "tcp", address)
	if err != nil {
		return nil, fmt.Errorf("listen on %s: %w", address, err)
	}
	return listener, nil
}

// Serve runs fusen until ctx ends, then shuts down.
func (s *Server) Serve(ctx context.Context, ownerListener, contentListener net.Listener) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	owner := newHTTPServer(s.log, s.ownerHandler())
	content := newHTTPServer(s.log, s.contentHandler())
	var background sync.WaitGroup
	for _, run := range []func(context.Context){s.watcher.Run, s.cloudSync.run, s.updates.run, s.guests.run} {
		background.Go(func() { run(ctx) })
	}

	served := make(chan error, 2)
	var serving sync.WaitGroup
	serving.Go(func() { served <- owner.Serve(ownerListener) })
	serving.Go(func() { served <- content.Serve(contentListener) })
	s.log.Info("fusen listening", "address", "http://"+ownerListener.Addr().String(),
		"content", "http://"+contentListener.Addr().String(), "version", s.version)

	var err error
	goodbye := uint16(socketStopped)
	select {
	case err = <-served:
		err = fmt.Errorf("serve: %w", err)
	case <-ctx.Done():
	case <-s.stopping:
		if s.isUpdating {
			goodbye = socketUpdating
		}
	}
	// Before anything else ends: agents hanging up and guests leaving would each be news for the open pages.
	s.hub.leave(goodbye, shutdownGrace)
	cancel()
	var wg sync.WaitGroup
	for _, srv := range []*http.Server{owner, content} {
		wg.Go(func() { shutdown(ctx, s.log, srv) })
	}
	wg.Wait()
	serving.Wait()
	background.Wait()
	s.sessions.Close()
	return err
}

func shutdown(ctx context.Context, log *slog.Logger, srv *http.Server) {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), shutdownGrace)
	defer cancel()
	err := srv.Shutdown(ctx)
	if err != nil && !errors.Is(err, http.ErrServerClosed) {
		err = srv.Close()
		if err != nil {
			log.Warn("close a server", "err", err)
		}
	}
}
