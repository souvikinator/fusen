package cli

import (
	"context"
	"log/slog"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"

	"github.com/spf13/cobra"

	"github.com/souvikinator/fusen/internal/agents"
	"github.com/souvikinator/fusen/internal/server"
)

func serveCmd(ctx context.Context, a *app) *cobra.Command {
	return a.configured(&cobra.Command{
		Use:         "serve",
		Short:       "Run fusen in the foreground",
		Args:        exactly(0),
		Annotations: marks(noUpdateLineKey),
		RunE:        func(_ *cobra.Command, _ []string) error { return runServe(ctx, a) },
	})
}

func runServe(ctx context.Context, a *app) error {
	ctx, stop := signal.NotifyContext(ctx, syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	logger := slog.New(slog.NewTextHandler(a.env.Stderr, nil))
	refreshAgents(a, logger)
	s, err := server.New(server.Options{Config: a.cfg, Logins: a.logins, Logger: logger, Version: a.env.Version, Site: a.env.Site, Executable: a.env.Executable, ReleaseKey: a.env.ReleaseKey})
	if err != nil {
		return err
	}
	return s.ListenAndServe(ctx)
}

func refreshAgents(a *app, log *slog.Logger) {
	if !a.isOnPath() {
		return
	}
	for _, driver := range agents.Drivers {
		check, err := a.installChanges(driver, true)
		if err != nil {
			log.Warn("check agent", "agent", driver.Label, "err", err)
			continue
		}
		if !check.Found || check.Changed == 0 {
			continue
		}
		_, err = a.installChanges(driver, false)
		if err != nil {
			log.Warn("update agent", "agent", driver.Label, "err", err)
			continue
		}
		log.Info("updated agent", "agent", driver.Label, "version", a.env.Version)
	}
}

func (a *app) isOnPath() bool {
	self, err := os.Stat(a.env.Executable)
	if err != nil {
		return false
	}
	for _, dir := range filepath.SplitList(a.env.Getenv("PATH")) {
		found, statErr := os.Stat(filepath.Join(dir, "fusen"))
		if statErr == nil && !found.IsDir() {
			return os.SameFile(self, found)
		}
	}
	return false
}
