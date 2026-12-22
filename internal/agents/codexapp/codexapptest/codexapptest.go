// Package codexapptest is a test stand-in for Codex's app-server daemon.
package codexapptest

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"golang.org/x/net/websocket"

	"github.com/souvikinator/fusen/internal/agents/codexapp"
)

// Turn is a turn a client started.
type Turn struct {
	Thread string
	Text   string
}

// Daemon listens where Codex's daemon would for Home, until Close.
type Daemon struct {
	Home string

	server  *http.Server
	mu      sync.Mutex
	states  map[string]string
	hooks   []codexapp.Hook
	turns   []Turn
	turned  chan struct{}
	clients map[*websocket.Conn]struct{}
}

// Start runs a daemon in a new home under /tmp.
func Start(ctx context.Context) (*Daemon, error) {
	const shortEnoughForUnixSocket = "/tmp"
	home, err := os.MkdirTemp(shortEnoughForUnixSocket, "codex")
	if err != nil {
		return nil, fmt.Errorf("start the codex daemon: %w", err)
	}
	socket := codexapp.Socket(home)
	err = os.MkdirAll(filepath.Dir(socket), 0o700)
	if err != nil {
		return nil, errors.Join(fmt.Errorf("start the codex daemon: %w", err), os.RemoveAll(home))
	}
	var config net.ListenConfig
	listener, err := config.Listen(ctx, "unix", socket)
	if err != nil {
		return nil, errors.Join(fmt.Errorf("start the codex daemon: %w", err), os.RemoveAll(home))
	}
	d := &Daemon{Home: home, states: map[string]string{}, turned: make(chan struct{}, 1), clients: map[*websocket.Conn]struct{}{}}
	d.server = &http.Server{Handler: websocket.Handler(d.serve), ReadHeaderTimeout: time.Second}
	go func() { _ = d.server.Serve(listener) }()
	return d, nil
}

// StartForTest runs a daemon that is closed when the test ends.
func StartForTest(t *testing.T) *Daemon {
	t.Helper()
	daemon, err := Start(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		closeErr := daemon.Close()
		if closeErr != nil {
			t.Error(closeErr)
		}
	})
	return daemon
}

// Close stops the daemon and removes its home.
func (d *Daemon) Close() error {
	return errors.Join(d.server.Close(), os.RemoveAll(d.Home))
}

// Hooks sets the hooks the daemon lists.
func (d *Daemon) Hooks(hooks ...codexapp.Hook) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.hooks = hooks
}

// Set puts a thread in a codexapp state, and tells every client, as the daemon does.
func (d *Daemon) Set(thread, state string) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.setLocked(thread, state)
}

func (d *Daemon) setLocked(thread, state string) {
	d.states[thread] = state
	about := threadNote{ThreadID: thread, Status: &status{Type: state}}
	for ws := range d.clients {
		// A send fails only to a client that hung up, and its serve loop removes it.
		_ = websocket.JSON.Send(ws, notification{Method: "thread/status/changed", Params: about})
		if state == codexapp.NotLoaded {
			_ = websocket.JSON.Send(ws, notification{Method: "thread/closed", Params: threadNote{ThreadID: thread}})
		}
	}
}

// notification is what the daemon pushes to its clients.
type notification struct {
	Method string `json:"method"`
	Params any    `json:"params"`
}

type threadNote struct {
	ThreadID string  `json:"threadId"`
	Status   *status `json:"status,omitempty"`
}

type status struct {
	Type string `json:"type"`
}

// Turns returns the turns started so far.
func (d *Daemon) Turns() []Turn {
	d.mu.Lock()
	defer d.mu.Unlock()
	return append([]Turn(nil), d.turns...)
}

// Turned is signalled after each turn starts.
func (d *Daemon) Turned() <-chan struct{} { return d.turned }

type request struct {
	ID     int             `json:"id"`
	Method string          `json:"method"`
	Params json.RawMessage `json:"params"`
}

type params struct {
	ThreadID string `json:"threadId"`
	Input    []struct {
		Text string `json:"text"`
	} `json:"input"`
}

var errBadThread = errors.New("invalid thread id")

func (d *Daemon) serve(ws *websocket.Conn) {
	d.mu.Lock()
	d.clients[ws] = struct{}{}
	d.mu.Unlock()
	defer func() {
		d.mu.Lock()
		defer d.mu.Unlock()
		delete(d.clients, ws)
	}()
	for {
		var req request
		err := websocket.JSON.Receive(ws, &req)
		if err != nil {
			return
		}
		if req.ID == 0 {
			continue
		}
		// A send fails only to a client that hung up, which ends this loop at the next Receive.
		_ = websocket.JSON.Send(ws, notification{Method: "thread/status/changed", Params: threadNote{}})
		result, err := d.answer(req)
		reply := map[string]any{"id": req.ID, "result": result}
		if err != nil {
			reply = map[string]any{"id": req.ID, "error": map[string]any{"code": -32600, "message": err.Error()}}
		}
		_ = websocket.JSON.Send(ws, reply)
	}
}

func (d *Daemon) answer(req request) (any, error) {
	var p params
	if len(req.Params) > 0 {
		_ = json.Unmarshal(req.Params, &p)
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	switch req.Method {
	case "thread/read":
		state, ok := d.states[p.ThreadID]
		if !ok {
			return nil, errBadThread
		}
		return map[string]any{"thread": map[string]any{"id": p.ThreadID, "status": status{Type: state}}}, nil
	case "turn/start":
		text := ""
		if len(p.Input) > 0 {
			text = p.Input[0].Text
		}
		d.turns = append(d.turns, Turn{Thread: p.ThreadID, Text: text})
		d.setLocked(p.ThreadID, codexapp.Active)
		select {
		case d.turned <- struct{}{}:
		default:
		}
		return map[string]any{"turn": map[string]string{"status": "inProgress"}}, nil
	case "hooks/list":
		return map[string]any{"data": []map[string]any{{"cwd": d.Home, "hooks": d.hooks}}}, nil
	default:
		return map[string]any{}, nil
	}
}
