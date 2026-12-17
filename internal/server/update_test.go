package server

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/souvikinator/fusen/internal/config"
	"github.com/souvikinator/fusen/internal/update"
)

func releaseServer(t *testing.T, tag string) (url string, asked *atomic.Int64) {
	t.Helper()
	asked = new(atomic.Int64)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked.Add(1)
		if r.URL.Path != "/releases/latest" {
			t.Errorf("path = %q", r.URL.Path)
		}
		writeJSON(w, http.StatusOK, map[string]string{"tag_name": tag})
	}))
	t.Cleanup(srv.Close)
	return srv.URL, asked
}

func newUpdateHarness(t *testing.T, version, releaseURL, executable string) *harness {
	t.Helper()
	cfg := config.Config{Port: 4747, ContentPort: 4749, Home: t.TempDir(), UpdateURL: releaseURL, CheckUpdates: true}
	return newUpdateHarnessWith(t, &cfg, version, executable)
}

func newUpdateHarnessWith(t *testing.T, cfg *config.Config, version, executable string) *harness {
	t.Helper()
	s, err := New(Options{Config: *cfg, Version: version, Logger: quietLogger(), Executable: executable})
	if err != nil {
		t.Fatal(err)
	}
	return startHarness(t, s, t.TempDir())
}

type updateView struct {
	Current   string `json:"current"`
	Latest    string `json:"latest"`
	Available bool   `json:"available"`
	Program   string `json:"program"`
	Worker    string `json:"worker"`
	Log       string `json:"log"`
	Status    *struct {
		To    string `json:"to"`
		State string `json:"state"`
	} `json:"status"`
}

func (h *harness) updateView() updateView {
	h.t.Helper()
	var out struct {
		Update updateView `json:"update"`
	}
	status := h.browser("GET", "/api/overview", nil, &out)
	if status != http.StatusOK {
		h.t.Fatalf("overview: %d", status)
	}
	return out.Update
}

func TestTheOverviewOffersANewerRelease(t *testing.T) {
	t.Parallel()
	url, _ := releaseServer(t, "v1.2.0")
	h := newUpdateHarness(t, "v1.0.0", url, "")
	before := h.updateView()
	if before.Current != "v1.0.0" || before.Latest != "" || before.Available || before.Status != nil {
		t.Errorf("before the first check: %+v", before)
	}
	h.server.updates.check(t.Context(), time.Now())
	after := h.updateView()
	if after.Latest != "v1.2.0" || !after.Available {
		t.Errorf("after the check: %+v", after)
	}
}

func TestTheOverviewIsNotNewerThanTheRunningRelease(t *testing.T) {
	t.Parallel()
	url, _ := releaseServer(t, "v1.0.0")
	h := newUpdateHarness(t, "v1.0.0", url, "")
	h.server.updates.check(t.Context(), time.Now())
	got := h.updateView()
	if got.Latest != "v1.0.0" || got.Available {
		t.Errorf("running the latest release: %+v", got)
	}
}

func TestAFailedCheckKeepsTheLastAnswerAndTheServerCarriesOn(t *testing.T) {
	t.Parallel()
	var failing atomic.Bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		if failing.Load() {
			w.WriteHeader(http.StatusBadGateway)
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{"tag_name": "v1.1.0"})
	}))
	t.Cleanup(srv.Close)
	h := newUpdateHarness(t, "v1.0.0", srv.URL, "")
	h.server.updates.check(t.Context(), time.Now())
	failing.Store(true)
	h.server.updates.check(t.Context(), time.Now().Add(2*update.CheckEvery))
	got := h.updateView()
	if got.Latest != "v1.1.0" || !got.Available {
		t.Errorf("after a failed check: %+v", got)
	}
}

func TestTheServerChecksWhenItStartsAndStopsWithItsContext(t *testing.T) {
	t.Parallel()
	url, asked := releaseServer(t, "v1.3.0")
	h := newUpdateHarness(t, "v1.0.0", url, "")
	ctx, cancel := context.WithCancel(t.Context())
	stopped := make(chan struct{})
	go func() {
		defer close(stopped)
		h.server.updates.run(ctx)
	}()
	deadline := time.Now().Add(5 * time.Second)
	for h.server.updates.known() == "" && time.Now().Before(deadline) {
		time.Sleep(time.Millisecond)
	}
	cancel()
	<-stopped
	if h.server.updates.known() != "v1.3.0" || asked.Load() != 1 {
		t.Errorf("latest = %q after %d lookups", h.server.updates.known(), asked.Load())
	}
}

func TestDevelopmentBuildsAndOptedOutServersNeverCheck(t *testing.T) {
	t.Parallel()
	url, asked := releaseServer(t, "v9.0.0")
	dev := newUpdateHarness(t, "dev", url, "")
	dev.server.updates.run(t.Context())
	quiet := newUpdateHarnessWith(t, &config.Config{Port: 4747, ContentPort: 4749, Home: t.TempDir(), UpdateURL: url}, "v1.0.0", "")
	quiet.server.updates.run(t.Context())
	if asked.Load() != 0 {
		t.Errorf("asked for releases %d times", asked.Load())
	}
}

func TestTheOverviewShowsHowTheLastUpdateWent(t *testing.T) {
	t.Parallel()
	h := newUpdateHarness(t, "v1.0.0", "", "")
	status := update.Status{To: "v1.1.0", State: update.Failed, Step: "download", At: time.Now()}
	err := update.WriteStatus(h.server.cfg.UpdateStatusFile(), status)
	if err != nil {
		t.Fatal(err)
	}
	got := h.updateView()
	if got.Status == nil || got.Status.To != "v1.1.0" || got.Status.State != "failed" {
		t.Errorf("status = %+v", got.Status)
	}
	err = os.WriteFile(h.server.cfg.UpdateStatusFile(), []byte("not json"), 0o600)
	if err != nil {
		t.Fatal(err)
	}
	got = h.updateView()
	if got.Status != nil || got.Current != "v1.0.0" {
		t.Errorf("an unreadable status should leave it out and still load: %+v", got)
	}
}

func fakeFusen(t *testing.T) (executable, args string) {
	t.Helper()
	dir := t.TempDir()
	executable, args = filepath.Join(dir, "fusen"), filepath.Join(dir, "args")
	script := "#!/bin/sh\necho \"$@\" > '" + args + "'\necho updating\n"
	err := os.WriteFile(executable, []byte(script), 0o700)
	if err != nil {
		t.Fatal(err)
	}
	return executable, args
}

func TestUpdatingFromThePageRunsTheUpdateInTheBackground(t *testing.T) {
	t.Parallel()
	url, _ := releaseServer(t, "v1.2.0")
	executable, args := fakeFusen(t)
	h := newUpdateHarness(t, "v1.0.0", url, executable)
	h.server.updates.check(t.Context(), time.Now())

	var out struct {
		To    string `json:"to"`
		Error string `json:"error"`
	}
	status := h.browser("POST", "/api/update", nil, &out)
	if status != http.StatusAccepted || out.To != "v1.2.0" {
		t.Fatalf("update: %d %+v", status, out)
	}
	logFile := h.server.cfg.UpdateLogFile()
	deadline := time.Now().Add(10 * time.Second)
	for !strings.Contains(readFile(t, logFile), "updating") && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	got := readFile(t, args)
	if got != "update --yes\n" {
		t.Errorf("arguments = %q", got)
	}
	info, err := os.Stat(logFile)
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Errorf("update log: %v %v", info, err)
	}
	waitForFailed(t, h)
}

func readFile(t *testing.T, name string) string {
	t.Helper()
	data, err := os.ReadFile(name)
	if err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}
	return string(data)
}

func TestUpdatingIsRefusedWhenThereIsNothingToUpdateTo(t *testing.T) {
	t.Parallel()
	url, _ := releaseServer(t, "v1.0.0")
	executable, args := fakeFusen(t)
	for name, tc := range map[string]struct{ version, want string }{
		"development build": {"dev-abc123", "development build"},
		"no newer release":  {"v1.0.0", "no newer release"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			h := newUpdateHarness(t, tc.version, url, executable)
			h.server.updates.check(t.Context(), time.Now())
			var out struct {
				Error string `json:"error"`
			}
			status := h.browser("POST", "/api/update", nil, &out)
			if status != http.StatusConflict || !strings.Contains(out.Error, tc.want) {
				t.Errorf("update: %d %+v", status, out)
			}
			if readFile(t, args) != "" {
				t.Error("the update ran")
			}
		})
	}
}

func TestUpdatingNeedsTheOwnersOwnPage(t *testing.T) {
	t.Parallel()
	h := newUpdateHarness(t, "v1.0.0", "", "")
	status := h.send("POST", "/api/update", nil, nil, map[string]string{"Sec-Fetch-Site": "cross-site"})
	if status != http.StatusForbidden {
		t.Errorf("a cross-site update: %d", status)
	}
}

func TestEveryStreamStartsWithTheServerVersion(t *testing.T) {
	t.Parallel()
	h := newUpdateHarness(t, "v1.4.0", "", "")
	id := h.open("live.html", "<p>x</p>")
	address := h.http.URL + "/api/pages/" + id + "/socket"
	opened, err := dialTab(t, h.http.Client(), address, ownOrigin(t, address))
	if err != nil {
		t.Fatal(err)
	}
	first := opened.next()
	if first != (message{Version: "v1.4.0", Event: eventThreads}) {
		t.Errorf("the stream began with %+v", first)
	}
}

func TestAnEarlyFailedUpdateCanBeTriedAgainButARunningOneCannot(t *testing.T) {
	t.Parallel()
	url, _ := releaseServer(t, "v1.2.0")
	for name, tc := range map[string]struct {
		status update.Status
		want   int
	}{
		"failed":        {update.Status{State: update.Failed, Step: "download", At: time.Now()}, http.StatusAccepted},
		"running":       {update.Status{State: update.Running, Step: "download", At: time.Now()}, http.StatusConflict},
		"stale running": {update.Status{State: update.Running, At: time.Now().Add(-updateRunningFor - time.Minute)}, http.StatusAccepted},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			executable, _ := fakeFusen(t)
			h := newUpdateHarness(t, "v1.0.0", url, executable)
			h.server.updates.check(t.Context(), time.Now())
			tc.status.To = "v1.2.0"
			err := update.WriteStatus(h.server.cfg.UpdateStatusFile(), tc.status)
			if err != nil {
				t.Fatal(err)
			}
			status := h.browser("POST", "/api/update", nil, nil)
			if status != tc.want {
				t.Errorf("update: %d, want %d", status, tc.want)
			}
			if status == http.StatusAccepted {
				waitForFailed(t, h)
			}
		})
	}
}

func waitForFailed(t *testing.T, h *harness) update.Status {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for {
		saved, ok, err := update.ReadStatus(h.server.cfg.UpdateStatusFile())
		if err != nil {
			t.Fatal(err)
		}
		if ok && saved.State == update.Failed {
			return saved
		}
		if time.Now().After(deadline) {
			t.Fatalf("status stayed %+v, want it failed", saved)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func TestAnUpdateThatEndsWithoutUpdatingIsRecordedAsFailed(t *testing.T) {
	t.Parallel()
	url, _ := releaseServer(t, "v1.2.0")
	executable := filepath.Join(t.TempDir(), "fusen")
	err := os.WriteFile(executable, []byte("#!/bin/sh\necho 'no release found' >&2\nexit 1\n"), 0o700)
	if err != nil {
		t.Fatal(err)
	}
	h := newUpdateHarness(t, "v1.0.0", url, executable)
	h.server.updates.check(t.Context(), time.Now())
	status := h.browser("POST", "/api/update", nil, nil)
	if status != http.StatusAccepted {
		t.Fatalf("update: %d", status)
	}
	saved := waitForFailed(t, h)
	if saved.To != "v1.2.0" || saved.Step != "start" || !strings.Contains(saved.Error, "exit status 1") {
		t.Errorf("status: %+v", saved)
	}
	status = h.browser("POST", "/api/update", nil, nil)
	if status != http.StatusAccepted {
		t.Errorf("trying again: %d", status)
	}
	waitForFailed(t, h)
}

func TestAnUpdateThatCannotStartIsRecordedAsFailed(t *testing.T) {
	t.Parallel()
	url, _ := releaseServer(t, "v1.2.0")
	h := newUpdateHarness(t, "v1.0.0", url, filepath.Join(t.TempDir(), "missing"))
	h.server.updates.check(t.Context(), time.Now())
	status := h.browser("POST", "/api/update", nil, nil)
	saved, ok, err := update.ReadStatus(h.server.cfg.UpdateStatusFile())
	if status != http.StatusInternalServerError || err != nil || !ok || saved.State != update.Failed || saved.Step != "start" || saved.Error == "" {
		t.Errorf("update: %d, status %+v %v %v", status, saved, ok, err)
	}
	if h.updateView().Status == nil {
		t.Error("the page can't see that the update failed")
	}
}

func TestTheOverviewSaysWhatAnUpdateWouldChange(t *testing.T) {
	t.Parallel()
	executable, _ := fakeFusen(t)
	link := filepath.Join(t.TempDir(), "fusen-link")
	err := os.Symlink(executable, link)
	if err != nil {
		t.Fatal(err)
	}
	want, err := filepath.EvalSymlinks(executable)
	if err != nil {
		t.Fatal(err)
	}
	h := newUpdateHarness(t, "v1.0.0", "", link)
	got := h.updateView()
	if got.Program != want || got.Worker != "" || got.Log != h.server.cfg.UpdateLogFile() {
		t.Errorf("not connected: %+v, want program %q", got, want)
	}
	worker := newFakeWorker(t)
	worker.connect(h.server)
	got = h.updateView()
	if got.Worker == "" || !strings.Contains(worker.url, got.Worker) {
		t.Errorf("connected: worker %q, want the host of %s", got.Worker, worker.url)
	}
}
