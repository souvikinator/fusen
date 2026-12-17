package server

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"net/http"
	"os/exec"
	"path/filepath"
	"sync"
	"time"

	"github.com/souvikinator/fusen/internal/cloudflare"
	"github.com/souvikinator/fusen/internal/proc"
	"github.com/souvikinator/fusen/internal/update"
)

const (
	stepServerStarted = "start"
	lookEvery         = time.Hour
	updateRunningFor  = 15 * time.Minute
)

type updates struct {
	s *Server

	mu     sync.Mutex
	latest string
}

func newUpdates(s *Server) *updates { return &updates{s: s} }

func (u *updates) run(ctx context.Context) {
	if !u.s.cfg.CheckUpdates || !update.IsRelease(u.s.version) {
		return
	}
	u.check(ctx, time.Now())
	tick := time.NewTicker(lookEvery)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case now := <-tick.C:
			u.check(ctx, now)
		}
	}
}

func (u *updates) check(ctx context.Context, now time.Time) {
	cache := update.Cache{File: u.s.cfg.UpdateFile()}
	latest, err := cache.Latest(ctx, update.NewSource(u.s.cfg.UpdateURL, u.s.version, u.s.releaseKey), now)
	if err != nil {
		u.s.log.Warn("check for updates", "err", err)
		return
	}
	u.mu.Lock()
	defer u.mu.Unlock()
	u.latest = latest
}

func (u *updates) known() string {
	u.mu.Lock()
	defer u.mu.Unlock()
	return u.latest
}

func (u *updates) view() map[string]any {
	latest := u.known()
	var status *update.Status
	saved, ok, err := update.ReadStatus(u.s.cfg.UpdateStatusFile())
	switch {
	case err != nil:
		u.s.log.Warn("read update status", "err", err)
	case ok:
		status = &saved
	}
	return map[string]any{
		"current": u.s.version, "latest": latest, "available": update.IsNewer(latest, u.s.version), "status": status,
		"program": u.program(), "worker": u.worker(), "log": u.s.cfg.UpdateLogFile(),
	}
}

func (u *updates) program() string {
	path := u.s.executable
	if path == "" {
		return ""
	}
	resolved, err := filepath.EvalSymlinks(path)
	if err != nil {
		u.s.log.Warn("resolve the fusen executable", "path", path, "err", err)
		return path
	}
	return resolved
}

func (u *updates) worker() string {
	conn, err := cloudflare.Load(u.s.cfg.CloudflareFile())
	if errors.Is(err, cloudflare.ErrNotConnected) {
		return ""
	}
	if err != nil {
		u.s.log.Warn("read the Cloudflare connection", "err", err)
		return ""
	}
	return conn.Host()
}

func (s *Server) startUpdate(w http.ResponseWriter, r *http.Request) {
	to, err := s.updates.start(r.Context())
	if err != nil {
		fail(s.log, w, r, err)
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]string{"to": to})
}

func (u *updates) start(ctx context.Context) (string, error) {
	u.mu.Lock()
	defer u.mu.Unlock()
	switch {
	case !update.IsRelease(u.s.version):
		return "", errorf(http.StatusConflict, "this is a development build (%s), which doesn't update", u.s.version)
	case !update.IsNewer(u.latest, u.s.version):
		return "", errorf(http.StatusConflict, "there is no newer release than %s", u.s.version)
	}
	file := u.s.cfg.UpdateStatusFile()
	saved, ok, err := update.ReadStatus(file)
	if err != nil {
		u.s.log.Warn("read update status", "err", err)
	}
	if ok && saved.State == update.Running && time.Since(saved.At) < updateRunningFor {
		return "", errorf(http.StatusConflict, "an update to %s is already running", saved.To)
	}
	status := update.Status{To: u.latest, State: update.Running, Step: stepServerStarted, At: time.Now()}
	err = update.WriteStatus(file, status)
	if err != nil {
		return "", err
	}
	cmd, err := u.launch(ctx, u.s.executable)
	if err != nil {
		status.State, status.Error, status.At = update.Failed, err.Error(), time.Now()
		writeErr := update.WriteStatus(file, status)
		return "", errors.Join(err, writeErr)
	}
	go u.reap(cmd, u.latest)
	return u.latest, nil
}

func (u *updates) launch(ctx context.Context, executable string) (*exec.Cmd, error) {
	cmd := exec.CommandContext(context.WithoutCancel(ctx), executable, "update", "--yes")
	err := proc.Start(cmd, u.s.cfg.UpdateLogFile())
	if err != nil {
		return nil, fmt.Errorf("start update: %w", err)
	}
	return cmd, nil
}

func (u *updates) reap(cmd *exec.Cmd, to string) {
	waitErr := cmd.Wait()
	u.mu.Lock()
	defer u.mu.Unlock()
	file := u.s.cfg.UpdateStatusFile()
	saved, ok, err := update.ReadStatus(file)
	if err != nil {
		u.s.log.Warn("read update status", "err", err)
	}
	if ok && saved.State != update.Running {
		return
	}
	reason := "fusen update ended without updating"
	if waitErr != nil {
		reason = fmt.Sprintf("%s: %v", reason, waitErr)
	}
	failed := update.Status{To: to, State: update.Failed, Step: cmp.Or(saved.Step, stepServerStarted), Error: reason, At: time.Now()}
	err = update.WriteStatus(file, failed)
	if err != nil {
		u.s.log.Warn("save update status", "err", err)
	}
}
