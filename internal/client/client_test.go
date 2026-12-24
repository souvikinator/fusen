package client

import (
	"context"
	"errors"
	"io"
	"io/fs"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"github.com/souvikinator/fusen/internal/config"
)

type fusen struct {
	*httptest.Server

	requests atomic.Int32
	cfg      config.Config
}

func newFusen(t *testing.T, handler http.HandlerFunc) *fusen {
	t.Helper()
	fake := &fusen{}
	fake.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fake.requests.Add(1)
		handler(w, r)
	}))
	t.Cleanup(fake.Close)
	address, err := url.Parse(fake.URL)
	if err != nil {
		t.Fatal(err)
	}
	port, err := strconv.Atoi(address.Port())
	if err != nil {
		t.Fatal(err)
	}
	fake.cfg = config.Config{Port: port, Home: t.TempDir()}
	return fake
}

func TestEnsureRunningDoesNotStartASecondFusenOnABadAnswer(t *testing.T) {
	t.Parallel()
	fake := newFusen(t, func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusInternalServerError) })

	err := New(fake.cfg).EnsureRunning(t.Context(), "/nonexistent/fusen", "v1")
	_, refused := errors.AsType[*APIError](err)
	if !refused {
		t.Fatalf("err = %v, want the server's answer, not an attempt to start another fusen", err)
	}
}

func TestStopWithNothingRunningSaysSo(t *testing.T) {
	t.Parallel()
	listener, err := (&net.ListenConfig{}).Listen(t.Context(), "tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	address, ok := listener.Addr().(*net.TCPAddr)
	if !ok {
		t.Fatalf("listening on %v, not TCP", listener.Addr())
	}
	port := address.Port
	_ = listener.Close()

	_, err = New(config.Config{Port: port, Home: t.TempDir()}).Stop(t.Context())
	if !errors.Is(err, ErrUnreachable) {
		t.Errorf("err = %v, want ErrUnreachable", err)
	}
}

func TestStopWaitsUntilTheProcessIsGone(t *testing.T) {
	t.Parallel()
	process := exec.CommandContext(t.Context(), "sleep", "60")
	err := process.Start()
	if err != nil {
		t.Fatal(err)
	}
	pid := process.Process.Pid
	var isStopping atomic.Bool
	fake := newFusen(t, func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/api/stop":
			isStopping.Store(true)
			go func() {
				time.Sleep(300 * time.Millisecond)
				_ = process.Process.Kill()
				_ = process.Wait()
			}()
			_, _ = w.Write([]byte(`{}`))
		case isStopping.Load():
			w.WriteHeader(http.StatusServiceUnavailable)
		default:
			_, _ = w.Write([]byte(`{"pid": ` + strconv.Itoa(pid) + `}`))
		}
	})

	stopped, err := New(fake.cfg).Stop(t.Context())
	if err != nil || stopped != pid {
		t.Fatalf("Stop: pid %d, %v; want %d", stopped, err, pid)
	}
	err = syscall.Kill(pid, 0)
	if !errors.Is(err, syscall.ESRCH) {
		t.Errorf("Stop returned while the process still ran: %v", err)
	}
}

func TestStopDoesntWaitForAnExitedProcessNobodyTookNoteOf(t *testing.T) {
	t.Parallel()
	process := exec.CommandContext(t.Context(), "sleep", "60")
	err := process.Start()
	if err != nil {
		t.Fatal(err)
	}
	fake := newFusen(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/stop" {
			// Until Wait, the killed process is a zombie of this one.
			_ = process.Process.Kill()
		}
		_, _ = w.Write([]byte(`{"pid": ` + strconv.Itoa(process.Process.Pid) + `}`))
	})
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
	defer cancel()

	_, err = New(fake.cfg).Stop(ctx)
	if err != nil {
		t.Errorf("Stop: %v", err)
	}
	_, killed := errors.AsType[*exec.ExitError](process.Wait())
	if !killed {
		t.Error("the killed process did not report an exit error")
	}
}

func TestARestartForAnotherVersionSaysItIsUpdating(t *testing.T) {
	t.Parallel()
	const gone = `{"pid": 2147483646, "version": "v1"}`
	for name, test := range map[string]struct {
		stop func(c *Client) error
		want string
	}{
		"a plain stop": {func(c *Client) error {
			_, err := c.Stop(t.Context())
			return err
		}, `{"updating":false}`},
		"a stop to update": {func(c *Client) error {
			_, err := c.StopToUpdate(t.Context())
			return err
		}, `{"updating":true}`},
		"another version taking over": {func(c *Client) error {
			err := c.EnsureRunning(t.Context(), "/nonexistent/fusen", "v2")
			if errors.Is(err, fs.ErrNotExist) {
				return nil
			}
			return err
		}, `{"updating":true}`},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			asked := make(chan string, 1)
			fake := newFusen(t, func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/api/stop" {
					body, _ := io.ReadAll(r.Body)
					asked <- strings.TrimSpace(string(body))
				}
				_, _ = w.Write([]byte(gone))
			})
			err := test.stop(New(fake.cfg))
			if err != nil {
				t.Fatal(err)
			}
			got := <-asked
			if got != test.want {
				t.Errorf("asked with %s, want %s", got, test.want)
			}
		})
	}
}

func TestStopStopsWaitingWhenTheCallerDoes(t *testing.T) {
	t.Parallel()
	fake := newFusen(t, func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"pid": 1}`))
	})
	ctx, cancel := context.WithTimeout(t.Context(), 300*time.Millisecond)
	defer cancel()

	started := time.Now()
	_, err := New(fake.cfg).Stop(ctx)
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("err = %v", err)
	}
	took := time.Since(started)
	if took > 3*time.Second {
		t.Errorf("Stop kept waiting for %v after its context ended", took)
	}
}

func TestAnUnusableKeyFileIsReportedBeforeAnyRequest(t *testing.T) {
	t.Parallel()
	fake := newFusen(t, func(http.ResponseWriter, *http.Request) {})
	err := os.WriteFile(fake.cfg.KeyFile(), nil, 0o600)
	if err != nil {
		t.Fatal(err)
	}

	err = New(fake.cfg).Do(t.Context(), http.MethodGet, "/health", nil, nil)
	if err == nil || errors.Is(err, ErrUnreachable) {
		t.Fatalf("err = %v, want the key file's problem", err)
	}
	got := fake.requests.Load()
	if got != 0 {
		t.Errorf("%d requests went out without a usable key", got)
	}
}

func TestNoKeyYetIsFine(t *testing.T) {
	t.Parallel()
	fake := newFusen(t, func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte(`{"pid": 7}`)) })
	_, err := os.Stat(filepath.Join(fake.cfg.Home, "key"))
	if err == nil {
		t.Fatal("the test home already has a key")
	}
	health, err := New(fake.cfg).Health(t.Context())
	if err != nil || health.PID != 7 {
		t.Errorf("health = %+v, err = %v", health, err)
	}
}

func TestStartIfOffLeavesARunningFusenAloneWhateverItsVersion(t *testing.T) {
	t.Parallel()
	for name, answer := range map[string]http.HandlerFunc{
		"another version": func(w http.ResponseWriter, _ *http.Request) { _, _ = io.WriteString(w, `{"pid":1,"version":"v0"}`) },
		"a bad answer":    func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusInternalServerError) },
	} {
		fake := newFusen(t, answer)
		err := New(fake.cfg).StartIfOff(t.Context(), "/nonexistent/fusen")
		_, refused := errors.AsType[*APIError](err)
		if err != nil && !refused {
			t.Errorf("%s: err = %v, want no attempt to start another fusen", name, err)
		}
	}
}
