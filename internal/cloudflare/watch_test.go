package cloudflare

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"golang.org/x/net/websocket"
)

func fakeSocket(t *testing.T) (client *Client, say chan<- string, hangUp chan<- struct{}) {
	t.Helper()
	messages, done := make(chan string), make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer s3cret" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		websocket.Server{Handler: func(conn *websocket.Conn) {
			for {
				select {
				case message := <-messages:
					if websocket.Message.Send(conn, message) != nil {
						return
					}
				case <-done:
					return
				}
			}
		}}.ServeHTTP(w, r)
	}))
	t.Cleanup(srv.Close)
	return NewClient(&Connection{URL: srv.URL, Secret: "s3cret"}), messages, done
}

func TestWatchNudgesOnConnectingAndWhenGuestsWrote(t *testing.T) {
	t.Parallel()
	client, say, hangUp := fakeSocket(t)
	nudges := make(chan struct{}, 4)
	ctx, stop := context.WithCancel(context.Background())
	stopped := make(chan error)
	go func() { stopped <- client.Watch(ctx, func() { nudges <- struct{}{} }) }()

	awaitNudge(t, nudges, "on connecting")
	say <- `{"event":"something new"}`
	say <- `{"event":"inbox"}`
	awaitNudge(t, nudges, "when guests wrote")
	if len(nudges) != 0 {
		t.Error("only inbox should nudge")
	}
	stop()
	err := <-stopped
	if err != nil {
		t.Errorf("asked to stop: %v", err)
	}
	close(hangUp)
}

func TestWatchSaysWhenTheConnectionIsLost(t *testing.T) {
	t.Parallel()
	client, _, hangUp := fakeSocket(t)
	stopped := make(chan error)
	nudges := make(chan struct{}, 1)
	go func() { stopped <- client.Watch(context.Background(), func() { nudges <- struct{}{} }) }()
	awaitNudge(t, nudges, "on connecting")
	close(hangUp)
	err := <-stopped
	if !errors.Is(err, ErrWorker) {
		t.Errorf("a lost connection: %v", err)
	}

	wrong := NewClient(&Connection{URL: client.conn.URL, Secret: "wrong"})
	err = wrong.Watch(context.Background(), func() { t.Error("nudged without connecting") })
	if !errors.Is(err, ErrWorker) {
		t.Errorf("a refused connection: %v", err)
	}
}

func TestPingSaysWhenTheConnectionCannotBeWrittenTo(t *testing.T) {
	t.Parallel()
	client, _, hangUp := fakeSocket(t)
	defer close(hangUp)
	conn, err := client.dial(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	err = conn.Close()
	if err != nil {
		t.Fatal(err)
	}
	err = ping(context.Background(), conn, time.Millisecond)
	if err == nil {
		t.Error("ping on a closed connection succeeded")
	}
}

func TestPingStopsQuietlyWhenAskedTo(t *testing.T) {
	t.Parallel()
	ctx, stop := context.WithCancel(context.Background())
	stop()
	err := ping(ctx, nil, time.Hour)
	if err != nil {
		t.Errorf("asked to stop: %v", err)
	}
}

func TestSocketURL(t *testing.T) {
	t.Parallel()
	for in, want := range map[string]string{
		"https://fusen.me.workers.dev": "wss://fusen.me.workers.dev",
		"http://127.0.0.1:8787":        "ws://127.0.0.1:8787",
	} {
		got := SocketURL(in)
		if got != want {
			t.Errorf("SocketURL(%q) = %q, want %q", in, got, want)
		}
	}
}

func awaitNudge(t *testing.T, nudges <-chan struct{}, when string) {
	t.Helper()
	select {
	case <-nudges:
	case <-time.After(10 * time.Second):
		t.Fatalf("fusen wasn't nudged %s", when)
	}
}
