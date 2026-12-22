// Package codexapp talks JSON-RPC to Codex's app-server: the daemon over its unix socket, or one of its own over stdio.
package codexapp

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"time"

	"golang.org/x/net/websocket"
)

// Socket returns where the daemon for the Codex home codexHome listens.
func Socket(codexHome string) string {
	return filepath.Join(codexHome, "app-server-control", "app-server-control.sock")
}

// Conn is one connection to an app-server. It is not safe for concurrent use.
type Conn struct {
	wire   wire
	lastID int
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
	daemon := &socketWire{ws: ws, unwatch: context.AfterFunc(ctx, func() { _ = ws.Close() })}
	return introduce(&Conn{wire: daemon}, version, false)
}

// Start runs program, a codex, as an app-server of its own that talks over stdio, and introduces fusen. It asks for
// the experimental methods too, which the queue is one of. Close ends the server.
func Start(ctx context.Context, program, version string) (*Conn, error) {
	server := exec.CommandContext(ctx, program, "app-server")
	requests, err := server.StdinPipe()
	if err != nil {
		return nil, fmt.Errorf("start a Codex app-server: %w", err)
	}
	replies, err := server.StdoutPipe()
	if err != nil {
		return nil, fmt.Errorf("start a Codex app-server: %w", err)
	}
	child := &childWire{server: server, requests: requests, output: replies, replies: json.NewDecoder(replies)}
	server.Stderr = &child.complaints
	err = server.Start()
	if err != nil {
		return nil, fmt.Errorf("start a Codex app-server: %w", err)
	}
	return introduce(&Conn{wire: child}, version, true)
}

func introduce(c *Conn, version string, experimental bool) (*Conn, error) {
	hello := map[string]any{
		"clientInfo":   map[string]string{"name": "fusen", "version": version},
		"capabilities": map[string]bool{"experimentalApi": experimental},
	}
	err := c.call("initialize", hello, nil)
	if err == nil {
		err = c.wire.send(message{Method: "initialized"})
	}
	if err != nil {
		return nil, errors.Join(err, c.Close())
	}
	return c, nil
}

// Close hangs up.
func (c *Conn) Close() error {
	err := c.wire.close()
	if err != nil {
		return fmt.Errorf("hang up on the Codex app-server: %w", err)
	}
	return nil
}

// threadKey names the thread in a request.
const threadKey = "threadId"

// userText is text as the input of a user message.
func userText(text string) []map[string]string {
	return []map[string]string{{"type": "text", "text": text}}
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
	err := c.call("thread/read", map[string]string{threadKey: thread}, &read)
	if err != nil {
		return "", err
	}
	return read.Thread.Status.Type, nil
}

// reloadGrace is how long an unloaded thread may take to load again before it counts as closed: a
// Codex window that resumes a session unloads its thread and loads it again at once.
const reloadGrace = 2 * time.Second

// Watch calls seen with the thread's state now, then each time the daemon says it changed, until
// seen returns false or the thread closes, which seen gets last, as NotLoaded.
func (c *Conn) Watch(thread string, seen func(state string) (more bool)) error {
	state, err := c.State(thread)
	for err == nil && seen(state) && state != NotLoaded {
		state, err = c.nextState(thread)
		if err == nil && state == NotLoaded {
			state, err = c.afterUnload(thread)
		}
	}
	return err
}

// afterUnload returns the thread's state once it loads again, or NotLoaded if it doesn't within
// reloadGrace.
func (c *Conn) afterUnload(thread string) (string, error) {
	err := c.wire.setReadDeadline(time.Now().Add(reloadGrace))
	for err == nil {
		var state string
		state, err = c.nextState(thread)
		switch {
		case errors.Is(err, os.ErrDeadlineExceeded):
			return NotLoaded, nil
		case err == nil && state != NotLoaded:
			err = c.wire.setReadDeadline(time.Time{})
			if err == nil {
				return state, nil
			}
		}
	}
	return "", fmt.Errorf("codex thread %s: %w", thread, err)
}

// nextState waits for the daemon to push a new state for the thread. It pushes them to every client.
func (c *Conn) nextState(thread string) (string, error) {
	for {
		var pushed notification
		err := c.wire.receive(&pushed)
		if err != nil {
			return "", fmt.Errorf("codex thread %s: %w", thread, err)
		}
		if pushed.Method != "thread/status/changed" && pushed.Method != "thread/closed" {
			continue
		}
		var about struct {
			ThreadID string `json:"threadId"`
			Status   struct {
				Type string `json:"type"`
			} `json:"status"`
		}
		err = json.Unmarshal(pushed.Params, &about)
		switch {
		case err != nil:
			return "", fmt.Errorf("codex %s: %w", pushed.Method, err)
		case about.ThreadID != thread:
		case pushed.Method == "thread/closed":
			return NotLoaded, nil
		default:
			return about.Status.Type, nil
		}
	}
}

// Hook is a hook Codex found in its config, as hooks/list reports it.
type Hook struct {
	Command     string `json:"command"`
	Enabled     bool   `json:"enabled"`
	TrustStatus string `json:"trustStatus"`
}

// Trusted reports whether Codex runs the hook: its owner trusted this exact version of it, or it is managed.
func (h Hook) Trusted() bool { return h.TrustStatus == "trusted" || h.TrustStatus == "managed" }

// Hooks returns the hooks Codex knows of.
func (c *Conn) Hooks() ([]Hook, error) {
	var listed struct {
		Data []struct {
			Hooks []Hook `json:"hooks"`
		} `json:"data"`
	}
	err := c.call("hooks/list", map[string]any{}, &listed)
	if err != nil {
		return nil, err
	}
	var hooks []Hook
	for _, folder := range listed.Data {
		hooks = append(hooks, folder.Hooks...)
	}
	return hooks, nil
}

// QueueAdd puts text in Codex's queue for the thread. Whichever server holds the thread starts a turn with it once
// the thread is idle.
func (c *Conn) QueueAdd(thread, text string) error {
	added := map[string]any{threadKey: thread, "input": userText(text), "clientUserMessageId": rand.Text()}
	return c.call("thread/queue/add", added, nil)
}

// StartTurn sends text as a new user message; in an Active thread it cuts the running turn short.
func (c *Conn) StartTurn(thread, text string) error {
	return c.call("turn/start", map[string]any{threadKey: thread, "input": userText(text)}, nil)
}

type message struct {
	ID     int             `json:"id,omitempty"`
	Method string          `json:"method,omitempty"`
	Params any             `json:"params,omitempty"`
	Result json.RawMessage `json:"result,omitempty"`
	Error  *Error          `json:"error,omitempty"`
}

// notification is a message the daemon sends without being asked.
type notification struct {
	Method string          `json:"method"`
	Params json.RawMessage `json:"params"`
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
	err := c.wire.send(message{ID: id, Method: method, Params: params})
	if err != nil {
		return fmt.Errorf("codex %s: %w", method, err)
	}
	for {
		var answer message
		err = c.wire.receive(&answer)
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
