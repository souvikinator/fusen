package codexapptest

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

// The files a stand-in app keeps next to its program.
const (
	queuedFile = "queued.json"
	brokenFile = "broken"
)

// Queued is a message added to a stand-in app's queue.
type Queued struct {
	Thread string `json:"thread"`
	Text   string `json:"text"`
}

// RunAsCodex makes a test binary act as the codex program when it is run as one, and reports whether it did.
// A test package that starts an app calls it first thing in TestMain, and exits with the code if it ran.
func RunAsCodex(args []string) (code int, ran bool) {
	if len(args) < 2 || filepath.Base(args[0]) != "codex" || args[1] != "app-server" {
		return 0, false
	}
	err := serveStdio(filepath.Dir(args[0]), os.Stdin, os.Stdout)
	if err != nil {
		_, _ = fmt.Fprintln(os.Stderr, err)
		return 1, true
	}
	return 0, true
}

// clientRequest is what a client of the stand-in app-server sends.
type clientRequest struct {
	ID     int    `json:"id"`
	Method string `json:"method"`
	Params struct {
		Capabilities struct {
			ExperimentalAPI bool `json:"experimentalApi"`
		} `json:"capabilities"`
		ThreadID string `json:"threadId"`
		Input    []struct {
			Text string `json:"text"`
		} `json:"input"`
		ClientUserMessageID string `json:"clientUserMessageId"`
	} `json:"params"`
}

// stdioServer answers one client. Like Codex, it takes the queue's methods only from a client that asked for the
// experimental ones.
type stdioServer struct {
	dir          string
	experimental bool
}

// serveStdio answers an app-server's client until it hangs up.
func serveStdio(dir string, requests io.Reader, replies io.Writer) error {
	server := stdioServer{dir: dir}
	for decoder := json.NewDecoder(requests); ; {
		var req clientRequest
		err := decoder.Decode(&req)
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("read a request: %w", err)
		}
		if req.ID == 0 {
			continue
		}
		reply := map[string]any{"id": req.ID, "result": map[string]any{}}
		err = server.handle(&req)
		if err != nil {
			reply = map[string]any{"id": req.ID, "error": map[string]any{"code": -32600, "message": err.Error()}}
		}
		err = json.NewEncoder(replies).Encode(reply)
		if err != nil {
			return fmt.Errorf("answer a request: %w", err)
		}
	}
}

func (s *stdioServer) handle(req *clientRequest) error {
	switch {
	case req.Method == "initialize":
		s.experimental = req.Params.Capabilities.ExperimentalAPI
		return nil
	case req.Method == "thread/queue/add" && s.experimental && len(req.Params.Input) == 1 && req.Params.ClientUserMessageID != "":
		return addToQueue(s.dir, Queued{Thread: req.Params.ThreadID, Text: req.Params.Input[0].Text})
	default:
		return fmt.Errorf("%w: %s", errRefused, req.Method)
	}
}

var (
	errBroken  = errors.New("the queue is broken")
	errRefused = errors.New("refused")
)

func addToQueue(dir string, added Queued) error {
	_, err := os.Stat(filepath.Join(dir, brokenFile))
	if err == nil {
		return errBroken
	}
	queued, err := readQueue(dir)
	if err != nil {
		return err
	}
	data, err := json.Marshal(append(queued, added))
	if err != nil {
		return fmt.Errorf("add to the queue: %w", err)
	}
	// Written whole and then renamed, so a test never reads half a queue.
	whole := filepath.Join(dir, queuedFile+".new")
	err = os.WriteFile(whole, data, 0o600)
	if err != nil {
		return fmt.Errorf("add to the queue: %w", err)
	}
	err = os.Rename(whole, filepath.Join(dir, queuedFile))
	if err != nil {
		return fmt.Errorf("add to the queue: %w", err)
	}
	return nil
}

func readQueue(dir string) ([]Queued, error) {
	data, err := os.ReadFile(filepath.Join(dir, queuedFile))
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("read the queue: %w", err)
	}
	var queued []Queued
	err = json.Unmarshal(data, &queued)
	if err != nil {
		return nil, fmt.Errorf("read the queue: %w", err)
	}
	return queued, nil
}

// App is a stand-in for the Codex app's app-server: a running program named codex, which can also serve a second one.
type App struct {
	// PID is the app-server's process, the one that would run a session's hooks.
	PID int

	dir  string
	quit func() error
}

// StartApp runs a stand-in app until the test ends. The package's TestMain must call RunAsCodex.
func StartApp(t *testing.T) *App {
	t.Helper()
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	program := filepath.Join(dir, "codex")
	err = os.Link(self, program)
	if err != nil {
		t.Fatal(err)
	}
	return runApp(t, program, dir)
}

func runApp(t *testing.T, program, dir string) *App {
	t.Helper()
	server := exec.CommandContext(context.WithoutCancel(t.Context()), program, "app-server") // ends when Quit hangs up
	client, err := server.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	err = server.Start()
	if err != nil {
		t.Fatal(err)
	}
	quit := func() error { return errors.Join(client.Close(), server.Wait()) }
	app := &App{PID: server.Process.Pid, dir: dir, quit: quit}
	t.Cleanup(func() { app.Quit(t) })
	return app
}

// Quit ends the app-server, as quitting the app does.
func (a *App) Quit(t *testing.T) {
	t.Helper()
	if a.quit == nil {
		return
	}
	err := a.quit()
	a.quit = nil
	if err != nil {
		t.Error(err)
	}
}

// BreakQueue makes adding to the queue fail from now on.
func (a *App) BreakQueue(t *testing.T) {
	t.Helper()
	err := os.WriteFile(filepath.Join(a.dir, brokenFile), nil, 0o600)
	if err != nil {
		t.Fatal(err)
	}
}

// Queued returns what was added to the queue, oldest first.
func (a *App) Queued(t *testing.T) []Queued {
	t.Helper()
	queued, err := readQueue(a.dir)
	if err != nil {
		t.Fatal(err)
	}
	return queued
}
