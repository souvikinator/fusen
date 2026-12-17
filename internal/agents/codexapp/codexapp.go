// Package codexapp talks JSON-RPC to Codex's app-server daemon over its unix socket.
package codexapp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"path/filepath"

	"golang.org/x/net/websocket"
)

// Socket returns where the daemon for the Codex home codexHome listens.
func Socket(codexHome string) string {
	return filepath.Join(codexHome, "app-server-control", "app-server-control.sock")
}

// Conn is one connection to the daemon. It is not safe for concurrent use.
type Conn struct {
	ws      *websocket.Conn
	unwatch func() bool
	lastID  int
}

// Dial connects to the daemon at socket and introduces fusen.
func Dial(ctx context.Context, socket, version string) (*Conn, error) {
	var dialer net.Dialer
	raw, err := dialer.DialContext(ctx, "unix", socket)
	if err != nil {
		return nil, fmt.Errorf("reach the Codex app-server: %w", err)
	}
	config, err := websocket.NewConfig("ws://localhost/", "http://localhost/")
	if err != nil {
		_ = raw.Close()
		return nil, fmt.Errorf("reach the Codex app-server: %w", err)
	}
	ws, err := websocket.NewClient(config, raw)
	if err != nil {
		_ = raw.Close()
		return nil, fmt.Errorf("reach the Codex app-server: %w", err)
	}
	c := &Conn{ws: ws, unwatch: context.AfterFunc(ctx, func() { _ = ws.Close() })}
	hello := map[string]any{"clientInfo": map[string]string{"name": "fusen", "version": version}}
	err = c.call("initialize", hello, nil)
	if err == nil {
		err = websocket.JSON.Send(ws, message{Method: "initialized"})
	}
	if err != nil {
		return nil, errors.Join(err, c.Close())
	}
	return c, nil
}

// Close hangs up.
func (c *Conn) Close() error {
	c.unwatch()
	err := c.ws.Close()
	if err != nil {
		return fmt.Errorf("hang up on the Codex app-server: %w", err)
	}
	return nil
}

// Thread states, as the daemon reports them.
const (
	Idle      = "idle"
	Active    = "active"
	NotLoaded = "notLoaded"
)

// State returns Idle, Active or NotLoaded for the session on this thread id.
func (c *Conn) State(thread string) (string, error) {
	var read struct {
		Thread struct {
			Status struct {
				Type string `json:"type"`
			} `json:"status"`
		} `json:"thread"`
	}
	err := c.call("thread/read", map[string]string{"threadId": thread}, &read)
	if err != nil {
		return "", err
	}
	return read.Thread.Status.Type, nil
}

// StartTurn sends text as a new user message; in an Active thread it cuts the running turn short.
func (c *Conn) StartTurn(thread, text string) error {
	input := []map[string]string{{"type": "text", "text": text}}
	return c.call("turn/start", map[string]any{"threadId": thread, "input": input}, nil)
}

type message struct {
	ID     int             `json:"id,omitempty"`
	Method string          `json:"method,omitempty"`
	Params any             `json:"params,omitempty"`
	Result json.RawMessage `json:"result,omitempty"`
	Error  *Error          `json:"error,omitempty"`
}

// Error is what the daemon answered when it turned a call down.
type Error struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

func (e *Error) Error() string { return fmt.Sprintf("%s (code %d)", e.Message, e.Code) }

func (c *Conn) call(method string, params, result any) error {
	c.lastID++
	id := c.lastID
	err := websocket.JSON.Send(c.ws, message{ID: id, Method: method, Params: params})
	if err != nil {
		return fmt.Errorf("codex %s: %w", method, err)
	}
	for {
		var answer message
		err = websocket.JSON.Receive(c.ws, &answer)
		if err != nil {
			return fmt.Errorf("codex %s: %w", method, err)
		}
		if answer.ID != id || answer.Method != "" {
			continue
		}
		if answer.Error != nil {
			return fmt.Errorf("codex %s: %w", method, answer.Error)
		}
		if result == nil {
			return nil
		}
		err = json.Unmarshal(answer.Result, result)
		if err != nil {
			return fmt.Errorf("codex %s: %w", method, err)
		}
		return nil
	}
}
