package server

import (
	"context"
	"errors"
	"net"
	"net/http"
	"sync/atomic"
	"testing"
	"time"

	"github.com/souvikinator/fusen/internal/store"
)

func loopbackShares() []store.Share { return []store.Share{{Network: "127.0.0.0/8"}} }

type deadListener struct{ net.Listener }

func (deadListener) Accept() (net.Conn, error) { return nil, errors.New("the port died") }
func (deadListener) Close() error              { return nil }
func (deadListener) Addr() net.Addr            { return &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1)} }

func TestAGuestPortThatDiedIsOpenedAgain(t *testing.T) {
	t.Parallel()
	g := newGuestListener(0, quietLogger(), http.NotFoundHandler(), loopbackShares, func([]store.Share) {})
	g.address = func() (net.IP, error) { return net.IPv4(127, 0, 0, 1), nil }
	var listens atomic.Int32
	g.listen = func(ctx context.Context, address string) (net.Listener, error) {
		if listens.Add(1) == 1 {
			return deadListener{}, nil
		}
		return (&net.ListenConfig{}).Listen(ctx, "tcp", address)
	}
	t.Cleanup(func() { g.close(context.Background()) })

	_, err := g.reconcile(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	select {
	case <-g.kick:
	case <-time.After(5 * time.Second):
		t.Fatal("a port that died did not ask to be looked at again")
	}
	_, err = g.reconcile(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	got := listens.Load()
	if got != 2 {
		t.Errorf("listened %d times, want the dead port replaced", got)
	}
}

func TestAGuestPortThatFailedToOpenIsTriedAgainSoon(t *testing.T) {
	t.Parallel()
	g := newGuestListener(0, quietLogger(), http.NotFoundHandler(), loopbackShares, func([]store.Share) {})
	g.address = func() (net.IP, error) { return net.IPv4(127, 0, 0, 1), nil }
	g.retry = 10 * time.Millisecond
	var listens atomic.Int32
	opened := make(chan struct{})
	g.listen = func(ctx context.Context, address string) (net.Listener, error) {
		if listens.Add(1) < 3 {
			return nil, errors.New("address already in use")
		}
		defer close(opened)
		return (&net.ListenConfig{}).Listen(ctx, "tcp", address)
	}
	ctx, cancel := context.WithCancel(context.Background())
	ran := make(chan struct{})
	go func() {
		defer close(ran)
		g.run(ctx)
	}()

	select {
	case <-opened:
	case <-time.After(5 * time.Second):
		t.Fatalf("after %d tries the port still wasn't open", listens.Load())
	}
	cancel()
	<-ran
	base, err := g.reconcile(context.Background())
	if err != nil || base != "" {
		t.Errorf("after fusen stopped, reconcile = %q, %v; want the port to stay closed", base, err)
	}
	if g.srv != nil {
		t.Error("the guest port is still open after fusen stopped")
	}
}
