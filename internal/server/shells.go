package server

import (
	"context"
	"errors"
	"fmt"
	"os"
	"time"

	"github.com/souvikinator/fusen/internal/cloudflare"
	"github.com/souvikinator/fusen/internal/store"
)

func (s *Server) renewShells(ctx context.Context, client *cloudflare.Client) error {
	conn := client.Connection()
	var failed error
	for _, record := range s.store.CloudflarePages() {
		if ctx.Err() != nil {
			break
		}
		if record.RenderedBy == s.version || !onWorker(&record, &conn) {
			continue
		}
		err := s.renewShell(ctx, record.PageID, &conn)
		if err != nil {
			failed = errors.Join(failed, fmt.Errorf("renew page %s on the Worker: %w", record.PageID, err))
		}
	}
	return failed
}

func (s *Server) renewShell(ctx context.Context, pageID string, conn *cloudflare.Connection) error {
	unlock := s.publishing.lock(pageID)
	defer unlock()
	record, ok := s.store.CloudflareOf(pageID)
	if !ok || record.RenderedBy == s.version || !onWorker(&record, conn) || isExpired(record.ExpiresAt, time.Now()) {
		return nil
	}
	page, ok := s.store.Page(pageID)
	if !ok {
		return nil
	}
	latest, err := s.store.LatestVersion(pageID)
	if errors.Is(err, store.ErrNoVersion) {
		return nil
	}
	if err != nil {
		return err
	}
	if latest.Number != record.Version {
		return nil
	}
	html, err := os.ReadFile(latest.File)
	if err != nil {
		return fmt.Errorf("read version %d of %s: %w", latest.Number, pageID, err)
	}
	job := &publishJob{page: page, html: html, checksum: latest.Checksum, number: latest.Number, out: &latest}
	save, err := cloudflareTarget{s}.upload(ctx, job)
	if err != nil {
		return err
	}
	return save()
}
