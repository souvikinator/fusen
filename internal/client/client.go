// Package client talks to the fusen process over its owner API, starting it when needed.
package client

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"syscall"
	"time"

	"github.com/souvikinator/fusen/internal/config"
	"github.com/souvikinator/fusen/internal/pause"
	"github.com/souvikinator/fusen/internal/proc"
)

// ErrUnreachable means nothing answered at all, as opposed to the server answering with an error.
var ErrUnreachable = errors.New("fusen is not running")

// Errors starting and stopping the background process.
var (
	ErrDidNotStart = errors.New("fusen did not start")
	ErrDidNotStop  = errors.New("fusen did not stop")
)

// APIError is the server's answer to a request it refused.
type APIError struct {
	Status  int
	Message string
}

func (e *APIError) Error() string { return e.Message }

const (
	aliveTimeout = 800 * time.Millisecond
	pollEvery    = 100 * time.Millisecond
	startTries   = 50
	stopTries    = 100
)

const maxLogBytes = 5 << 20

// Client is safe for concurrent use.
type Client struct {
	cfg  config.Config
	base string
	http *http.Client
}

// New returns a client for the fusen described by cfg.
func New(cfg config.Config) *Client {
	return &Client{cfg: cfg, base: cfg.OwnerBase(), http: &http.Client{}}
}

// Health is what /health says about the running process.
type Health struct {
	PID     int    `json:"pid"`
	Version string `json:"version"`
}

// Health asks the running process about itself.
func (c *Client) Health(ctx context.Context) (Health, error) {
	ctx, cancel := context.WithTimeout(ctx, aliveTimeout)
	defer cancel()
	var health Health
	err := c.Do(ctx, http.MethodGet, "/health", nil, &health)
	return health, err
}

// Alive reports whether fusen is running.
func (c *Client) Alive(ctx context.Context) bool {
	_, err := c.Health(ctx)
	return err == nil
}

// Do sends a request and decodes the JSON answer into out, if out is not nil.
func (c *Client) Do(ctx context.Context, method, path string, body, out any) error {
	req, err := c.newRequest(ctx, method, path, body)
	if err != nil {
		return err
	}
	resp, err := c.http.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return fmt.Errorf("%s %s: %w", method, path, ctx.Err())
		}
		return fmt.Errorf("%w: %w", ErrUnreachable, err)
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	if err != nil {
		return fmt.Errorf("%w: %w", ErrUnreachable, err)
	}
	if resp.StatusCode != http.StatusOK {
		var answer struct {
			Error string `json:"error"`
		}
		if json.Unmarshal(data, &answer) != nil || answer.Error == "" {
			answer.Error = fmt.Sprintf("%s %s failed with %d", method, path, resp.StatusCode)
		}
		return &APIError{Status: resp.StatusCode, Message: answer.Error}
	}
	if out == nil {
		return nil
	}
	err = json.Unmarshal(data, out)
	if err != nil {
		return fmt.Errorf("read answer to %s %s: %w", method, path, err)
	}
	return nil
}

func (c *Client) newRequest(ctx context.Context, method, path string, body any) (*http.Request, error) {
	var reader io.Reader
	if body != nil {
		data, err := json.Marshal(body)
		if err != nil {
			return nil, fmt.Errorf("encode request: %w", err)
		}
		reader = bytes.NewReader(data)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.base+path, reader)
	if err != nil {
		return nil, fmt.Errorf("build request: %w", err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Fusen", "1")
	key, err := config.ReadKey(c.cfg.KeyFile())
	if err != nil && !errors.Is(err, config.ErrNoKey) {
		return nil, err
	}
	if err == nil {
		req.Header.Set(config.KeyHeader, key)
	}
	return req, nil
}

// Query builds a query string, leaving out empty values.
func Query(values map[string]string) string {
	query := url.Values{}
	for key, value := range values {
		if value != "" {
			query.Set(key, value)
		}
	}
	return query.Encode()
}

// EnsureRunning starts fusen unless it already runs as this version, restarting other versions.
func (c *Client) EnsureRunning(ctx context.Context, executable, version string) error {
	health, err := c.Health(ctx)
	switch {
	case err == nil && health.Version == version:
		return nil
	case err == nil:
		err = c.halt(ctx, health.PID, stopRequest{Updating: true})
		if err != nil {
			return err
		}
	case !errors.Is(err, ErrUnreachable):
		return err
	}
	return c.start(ctx, executable)
}

// StartIfOff starts fusen when nothing answers, and leaves a running one alone, whatever its version: two versions in
// use at once would otherwise keep restarting each other.
func (c *Client) StartIfOff(ctx context.Context, executable string) error {
	_, err := c.Health(ctx)
	if !errors.Is(err, ErrUnreachable) {
		return err
	}
	return c.start(ctx, executable)
}

func (c *Client) start(ctx context.Context, executable string) error {
	logFile := c.cfg.LogFile()
	rotate(logFile)
	cmd := exec.CommandContext(context.WithoutCancel(ctx), executable, "serve")
	err := proc.Start(cmd, logFile)
	if err != nil {
		return fmt.Errorf("start fusen: %w", err)
	}
	_ = cmd.Process.Release()
	err = waitFor(ctx, startTries, func() bool { return c.Alive(ctx) })
	if err != nil {
		if errors.Is(err, errTimedOut) {
			return fmt.Errorf("%w; see %s", ErrDidNotStart, logFile)
		}
		return err
	}
	return nil
}

var errTimedOut = errors.New("timed out")

func waitFor(ctx context.Context, tries int, isDone func() bool) error {
	for range tries {
		if ctx.Err() != nil {
			return fmt.Errorf("stopped waiting: %w", ctx.Err())
		}
		if isDone() {
			return nil
		}
		if !pause.For(ctx, pollEvery) {
			return fmt.Errorf("stopped waiting: %w", ctx.Err())
		}
	}
	return errTimedOut
}

func processRuns(pid int) bool {
	const probeOnly = syscall.Signal(0)
	err := syscall.Kill(pid, probeOnly)
	return err == nil || errors.Is(err, syscall.EPERM)
}

func rotate(logFile string) {
	info, err := os.Stat(logFile)
	if err == nil && info.Size() > maxLogBytes {
		_ = os.Rename(logFile, logFile+".1")
	}
}

type stopRequest struct {
	Updating bool `json:"updating"`
}

// Stop ends the running fusen, waits until its process is gone, and returns its pid.
func (c *Client) Stop(ctx context.Context) (pid int, err error) { return c.stopFor(ctx, stopRequest{}) }

// StopToUpdate is Stop for a fusen about to come back as another version: open pages say that it is updating, and not
// that it isn't running.
func (c *Client) StopToUpdate(ctx context.Context) (pid int, err error) {
	return c.stopFor(ctx, stopRequest{Updating: true})
}

func (c *Client) stopFor(ctx context.Context, why stopRequest) (pid int, err error) {
	health, err := c.Health(ctx)
	if err != nil {
		return 0, err
	}
	return health.PID, c.halt(ctx, health.PID, why)
}

func (c *Client) halt(ctx context.Context, pid int, why stopRequest) error {
	err := c.Do(ctx, http.MethodPost, "/api/stop", why, nil)
	if err != nil {
		return fmt.Errorf("stop fusen: %w", err)
	}
	err = waitFor(ctx, stopTries, func() bool { return !processRuns(pid) })
	if err != nil {
		if errors.Is(err, errTimedOut) {
			return fmt.Errorf("%w (pid %d)", ErrDidNotStop, pid)
		}
		return err
	}
	return nil
}
