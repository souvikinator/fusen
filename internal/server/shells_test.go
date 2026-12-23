package server

import (
	"context"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/souvikinator/fusen/internal/store"
)

func publishedOnWorker(t *testing.T) (h *sharingHarness, worker *fakeWorker, id string, before store.Cloudflare) {
	t.Helper()
	h = newSharingHarness(t)
	worker = newFakeWorker(t)
	worker.connect(h.server)
	id = h.open("plan.html", "<body><h1>Plan</h1></body>")
	status, out := h.publish(id, targetCloudflare)
	if status != 200 {
		t.Fatalf("publish: %d %+v", status, out)
	}
	before, ok := h.server.store.CloudflareOf(id)
	if !ok {
		t.Fatal("the page is not recorded on the Worker")
	}
	worker.seen(func() { worker.pages[id] = fakePage{shell: "stale"} })
	return h, worker, id, before
}

func (h *sharingHarness) renew() {
	h.t.Helper()
	client, err := h.server.worker()
	if err != nil {
		h.t.Fatal(err)
	}
	err = h.server.renewShells(h.t.Context(), client)
	if err != nil {
		h.t.Fatal(err)
	}
}

func (h *sharingHarness) setRecord(record *store.Cloudflare) {
	h.t.Helper()
	err := h.server.store.SetCloudflare(*record)
	if err != nil {
		h.t.Fatal(err)
	}
}

func TestAShellFromAnotherVersionIsPushedAgainWithTheSameLink(t *testing.T) {
	t.Parallel()
	h, worker, id, before := publishedOnWorker(t)
	old := before
	old.RenderedBy = "v0.9.0"
	h.setRecord(&old)
	h.renew()

	after, _ := h.server.store.CloudflareOf(id)
	if after.RenderedBy != "test" {
		t.Errorf("rendered by %q, want this version", after.RenderedBy)
	}
	if after.Token != before.Token || after.Link != before.Link || after.Version != before.Version ||
		!after.ExpiresAt.Equal(before.ExpiresAt.Time) {
		t.Errorf("the link changed:\nbefore %+v\nafter  %+v", before, after)
	}
	page := worker.page(id)
	if !strings.Contains(page.shell, `data-fusen-role="guest"`) || !strings.Contains(page.content, "<h1>Plan</h1>") ||
		page.meta["token"] != before.Token || page.meta["version"] != float64(before.Version) {
		t.Errorf("the Worker has %+v", page)
	}
}

func TestAStoppingFusenRenewsNoMoreShells(t *testing.T) {
	t.Parallel()
	h, worker, id, before := publishedOnWorker(t)
	old := before
	old.RenderedBy = "v0.9.0"
	h.setRecord(&old)
	client, err := h.server.worker()
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	err = h.server.renewShells(ctx, client)
	if err != nil {
		t.Fatal(err)
	}
	var shell string
	worker.seen(func() { shell = worker.pages[id].shell })
	after, _ := h.server.store.CloudflareOf(id)
	if shell != "stale" || after.RenderedBy != "v0.9.0" {
		t.Errorf("renewed while stopping: shell %q, rendered by %s", shell, after.RenderedBy)
	}
}

func TestAShellFromThisVersionIsLeftAlone(t *testing.T) {
	t.Parallel()
	h, worker, id, before := publishedOnWorker(t)
	if before.RenderedBy != "test" {
		t.Fatalf("publishing recorded %q as the version that rendered the shell", before.RenderedBy)
	}
	h.renew()
	if worker.page(id).shell != "stale" {
		t.Error("a current shell was pushed again")
	}
}

func TestAnExpiredLinkIsNotPushedAgain(t *testing.T) {
	t.Parallel()
	h, worker, id, before := publishedOnWorker(t)
	old := before
	old.RenderedBy = "v0.9.0"
	past := store.Time{Time: time.Now().Add(-time.Hour)}
	old.ExpiresAt = &past
	h.setRecord(&old)
	h.renew()
	if worker.page(id).shell != "stale" {
		t.Error("an expired page was pushed again")
	}
	after, _ := h.server.store.CloudflareOf(id)
	if after.RenderedBy != "v0.9.0" {
		t.Errorf("rendered by %q", after.RenderedBy)
	}
}

func TestANewVersionOfFusenPushesShellsWhenItConnects(t *testing.T) {
	t.Parallel()
	h, worker, id, before := publishedOnWorker(t)
	newer, err := New(Options{Config: h.server.cfg, Version: "v2", Logger: quietLogger()})
	if err != nil {
		t.Fatal(err)
	}
	startHarness(t, newer, h.project)
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		record, _ := newer.store.CloudflareOf(id)
		if record.RenderedBy == "v2" {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	record, _ := newer.store.CloudflareOf(id)
	if record.RenderedBy != "v2" || record.Link != before.Link || record.Version != before.Version {
		t.Errorf("after connecting: %+v", record)
	}
	if !strings.Contains(worker.page(id).shell, `data-fusen-role="guest"`) {
		t.Errorf("the Worker still has %q", worker.page(id).shell)
	}
}

func TestAPageWhoseCopyIsGoneDoesNotStopTheOthersOrTheSync(t *testing.T) {
	t.Parallel()
	h, worker, id, before := publishedOnWorker(t)
	second := h.open("other.html", "<body><h1>Other</h1></body>")
	status, _ := h.publish(second, targetCloudflare)
	if status != 200 {
		t.Fatalf("publish: %d", status)
	}
	for _, pageID := range []string{id, second} {
		record, _ := h.server.store.CloudflareOf(pageID)
		record.RenderedBy = "v0.9.0"
		h.setRecord(&record)
	}
	lost, ok := h.server.store.LatestVersion(id)
	if !ok {
		t.Fatal("the page has no version")
	}
	err := os.Remove(h.server.store.VersionFile(lost))
	if err != nil {
		t.Fatal(err)
	}
	client, err := h.server.worker()
	if err != nil {
		t.Fatal(err)
	}
	err = h.server.renewShells(t.Context(), client)
	if err == nil || !strings.Contains(err.Error(), id) {
		t.Errorf("renew should report the page with no copy: %v", err)
	}
	renewed, _ := h.server.store.CloudflareOf(second)
	broken, _ := h.server.store.CloudflareOf(id)
	if renewed.RenderedBy != "test" || broken.RenderedBy != "v0.9.0" || broken.Link != before.Link {
		t.Errorf("renewed %q, broken %q", renewed.RenderedBy, broken.RenderedBy)
	}
	if worker.page(id).shell != "stale" {
		t.Error("the page with no copy was changed on the Worker")
	}
}

func TestTheSyncConnectsEvenWhenAPageCannotBeRenewed(t *testing.T) {
	t.Parallel()
	h, worker, id, _ := publishedOnWorker(t)
	record, _ := h.server.store.CloudflareOf(id)
	record.RenderedBy = "v0.9.0"
	h.setRecord(&record)
	lost, ok := h.server.store.LatestVersion(id)
	if !ok {
		t.Fatal("the page has no version")
	}
	err := os.Remove(h.server.store.VersionFile(lost))
	if err != nil {
		t.Fatal(err)
	}
	newer, err := New(Options{Config: h.server.cfg, Version: "v2", Logger: quietLogger()})
	if err != nil {
		t.Fatal(err)
	}
	startHarness(t, newer, h.project)
	deadline := time.Now().Add(10 * time.Second)
	for worker.listeners() == 0 && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	if worker.listeners() == 0 {
		t.Error("the sync never connected to the Worker")
	}
}
