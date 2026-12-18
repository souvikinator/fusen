package cli

import (
	"bytes"
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/souvikinator/fusen/internal/client"
	"github.com/souvikinator/fusen/internal/config"
	"github.com/souvikinator/fusen/internal/handoff"
)

func TestAWakeThatCannotSettleStillWakesAndSaysWhy(t *testing.T) {
	t.Parallel()
	fake := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/confirm") {
			http.Error(w, `{"error":"no such handoff"}`, http.StatusNotFound)
			return
		}
		_, _ = w.Write([]byte(`{"status":"comments","text":"make it blue","handoff":"h1"}`))
	}))
	t.Cleanup(fake.Close)
	address, err := url.Parse(fake.URL)
	if err != nil {
		t.Fatal(err)
	}
	vars := map[string]string{"FUSEN_PORT": address.Port(), "FUSEN_HOME": t.TempDir()}
	cfg, err := config.FromEnv(func(name string) string { return vars[name] }, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	_, err = config.EnsureKey(cfg.KeyFile())
	if err != nil {
		t.Fatal(err)
	}
	var stderr bytes.Buffer
	a := &app{cfg: cfg, client: client.New(cfg), env: Env{Stderr: &stderr}}

	err = hookWake(context.Background(), a, handoff.Query{Session: "s"}, time.Second)

	exit, ok := errors.AsType[*exitError](err)
	if !ok || exit.code != wakeExitCode {
		t.Fatalf("hookWake = %v, want the wake exit code", err)
	}
	if !strings.Contains(stderr.String(), "make it blue") || !strings.Contains(stderr.String(), "confirm handoff") {
		t.Errorf("stderr = %q, want the comments and why settling failed", stderr.String())
	}
}
