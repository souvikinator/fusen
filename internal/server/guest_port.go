package server

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"slices"
	"strconv"
	"sync"
	"time"

	"github.com/souvikinator/fusen/internal/store"
)

const (
	recheck   = 30 * time.Second
	retryOpen = time.Second
)

// A guestListener keeps the wifi guests' port open on the laptop's address while there are links that work there.
// moved hears of every change to that address, with the links shared at the time.
type guestListener struct {
	port    int
	log     *slog.Logger
	handler http.Handler
	shares  func() []store.Share
	moved   func(shares []store.Share)
	address func() (net.IP, error)
	listen  func(ctx context.Context, address string) (net.Listener, error)
	kick    chan struct{}
	retry   time.Duration

	mu      sync.Mutex
	srv     *http.Server
	current string
	seen    string
	done    chan struct{}
	closed  bool
}

func newGuestListener(
	port int, log *slog.Logger, handler http.Handler, shares func() []store.Share, moved func([]store.Share),
) *guestListener {
	return &guestListener{
		port:    port,
		log:     log,
		handler: handler,
		shares:  shares,
		moved:   moved,
		address: LANAddress,
		listen: func(ctx context.Context, address string) (net.Listener, error) {
			return (&net.ListenConfig{}).Listen(ctx, "tcp", address)
		},
		kick:  make(chan struct{}, 1),
		retry: retryOpen,
	}
}

func (g *guestListener) changed() {
	select {
	case g.kick <- struct{}{}:
	default:
	}
}

func (g *guestListener) run(ctx context.Context) {
	defer g.close(ctx)
	failed := time.Duration(0)
	for ctx.Err() == nil {
		next := recheck
		_, err := g.reconcile(ctx)
		if err != nil {
			g.log.Warn("guest port", "err", err)
			failed = min(max(2*failed, g.retry), recheck)
			next = failed
		} else {
			failed = 0
		}
		g.wait(ctx, next)
	}
}

func (g *guestListener) wait(ctx context.Context, d time.Duration) {
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-ctx.Done():
	case <-g.kick:
	case <-timer.C:
	}
}

func (g *guestListener) reconcile(ctx context.Context) (string, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	shares := g.shares()
	if g.closed || len(shares) == 0 {
		g.stopLocked(ctx)
		return "", nil
	}
	ip, err := g.address()
	g.noticeLocked(shares, ip)
	if err != nil {
		g.stopLocked(ctx)
		return "", err
	}
	if !slices.ContainsFunc(shares, func(share store.Share) bool { return onNetwork(share.Network, ip) }) {
		g.stopLocked(ctx)
		return "", nil
	}
	want := net.JoinHostPort(ip.String(), strconv.Itoa(g.port))
	if g.current == want && g.running() {
		return "http://" + want, nil
	}
	g.stopLocked(ctx)
	listener, err := g.listen(ctx, want)
	if err != nil {
		return "", fmt.Errorf("open the guest port %s: %w", want, err)
	}
	srv, done := newHTTPServer(g.log, g.handler), make(chan struct{})
	go func() {
		err := srv.Serve(listener)
		close(done)
		if !errors.Is(err, http.ErrServerClosed) {
			g.log.Warn("guest port stopped", "err", err)
			g.changed()
		}
	}()
	g.srv, g.current, g.done = srv, want, done
	g.log.Info("guest port open", "address", "http://"+want)
	return "http://" + want, nil
}

// noticeLocked tells moved when the laptop's address is another than last time, or gone: links made on another
// network stop or start working, and a link on this one may now point at an old address.
func (g *guestListener) noticeLocked(shares []store.Share, ip net.IP) {
	seen := ""
	if ip != nil {
		seen = ip.String()
	}
	if seen == g.seen {
		return
	}
	g.seen = seen
	g.moved(shares)
}

func (g *guestListener) base(ctx context.Context) (string, error) {
	base, err := g.reconcile(ctx)
	if err != nil {
		return "", err
	}
	if base == "" {
		return "", ErrNoWifi
	}
	return base, nil
}

func (g *guestListener) running() bool {
	select {
	case <-g.done:
		return false
	default:
		return true
	}
}

func (g *guestListener) close(ctx context.Context) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.closed = true
	g.stopLocked(ctx)
}

func (g *guestListener) stopLocked(ctx context.Context) {
	if g.srv == nil {
		return
	}
	shutdown(ctx, g.log, g.srv)
	<-g.done
	g.log.Info("guest port closed", "address", "http://"+g.current)
	g.srv, g.current = nil, ""
}
