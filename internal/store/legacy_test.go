package store

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// oldHome makes a home in the older layout: state.json and its backup, and a version file
// under versions/<page-id>/ that the version record names by its full path.
func oldHome(t *testing.T) string {
	t.Helper()
	home := t.TempDir()
	versionFile := filepath.Join(home, "versions", "p_aaaa0001", "v-1234.html")
	err := os.MkdirAll(filepath.Dir(versionFile), 0o700)
	if err != nil {
		t.Fatal(err)
	}
	err = os.WriteFile(versionFile, []byte("<p>published</p>"), 0o600)
	if err != nil {
		t.Fatal(err)
	}
	state := fmt.Sprintf(`{
  "format": 2,
  "pages": {
    "p_aaaa0001": {"id": "p_aaaa0001", "file": "/x/a.html", "cwd": "/x", "session": "s1", "agent": "claude",
      "title": "A", "createdAt": "2026-10-30T09:13:22.195Z", "updatedAt": "2026-10-30T09:20:00.000Z", "contentKey": "key-a"},
    "p_bbbb0002": {"id": "p_bbbb0002", "file": "/x/b.html", "cwd": "/x", "session": null, "agent": null,
      "title": "B", "createdAt": "2026-10-30T09:13:22.195Z", "updatedAt": "2026-10-30T09:20:00.000Z", "contentKey": "key-b"}
  },
  "comments": {
    "c_00000001": {"id": "c_00000001", "pageId": "p_aaaa0001", "parentId": null, "author": "user", "body": "hi",
      "anchor": {"quote": "p99"}, "status": "sent", "createdAt": "2026-10-30T09:14:00.000Z", "sentAt": "2026-10-30T09:15:00.000Z"},
    "c_00000002": {"id": "c_00000002", "pageId": "p_aaaa0001", "parentId": "c_00000001", "author": "agent", "body": "ok",
      "anchor": null, "status": "posted", "createdAt": "2026-10-30T09:16:00.000Z"},
    "c_00000003": {"id": "c_00000003", "pageId": "p_bbbb0002", "parentId": null, "author": "guest", "body": "guest",
      "anchor": null, "status": "posted", "guestId": "g", "createdAt": "2026-10-30T09:17:00.000Z"}
  },
  "versions": {
    "v_00000001": {"id": "v_00000001", "pageId": "p_aaaa0001", "number": 3, "file": %q, "bytes": 16, "checksum": "abc",
      "createdAt": "2026-10-30T09:18:00.000Z"}
  },
  "shares": {
    "s_00000001": {"id": "s_00000001", "pageId": "p_aaaa0001", "token": "tok", "createdAt": "2026-10-30T09:19:00.000Z"}
  },
  "gists": {
    "p_bbbb0002": {"pageId": "p_bbbb0002", "gistId": "g1", "filename": "b.html", "link": "https://gist/g1", "version": 1,
      "updatedAt": "2026-10-30T09:19:30.000Z"}
  },
  "cloudflare": {
    "p_aaaa0001": {"pageId": "p_aaaa0001", "token": "ctok", "link": "https://cf/x", "version": 3,
      "updatedAt": "2026-10-30T09:19:45.000Z"}
  }
}`, versionFile)
	writeLegacy(t, home, state)
	err = os.WriteFile(filepath.Join(home, "state.json.bak"), []byte("{}"), 0o600)
	if err != nil {
		t.Fatal(err)
	}
	return home
}

func exists(t *testing.T, file string) bool {
	t.Helper()
	_, err := os.Stat(file)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		t.Fatal(err)
	}
	return err == nil
}

func TestMigratingFromTheOldLayout(t *testing.T) {
	t.Parallel()
	home := oldHome(t)
	s, err := Open(home, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(s.Pages()) != 2 || len(s.Threads("p_aaaa0001")) != 1 || len(s.Threads("p_bbbb0002")) != 1 {
		t.Fatalf("pages=%+v", s.Pages())
	}
	version, ok := s.LatestVersion("p_aaaa0001")
	if !ok || version.File != "v-1234.html" || version.Number != 3 || version.Checksum != "abc" {
		t.Fatalf("version = %+v", version)
	}
	_, hasGist := s.GistOf("p_bbbb0002")
	_, hasCloudflare := s.CloudflareOf("p_aaaa0001")
	if !hasGist || !hasCloudflare || len(s.Shares("p_aaaa0001")) != 1 {
		t.Fatalf("gist=%v cloudflare=%v shares=%v", hasGist, hasCloudflare, s.Shares("p_aaaa0001"))
	}

	oldFile := filepath.Join(home, "versions", "p_aaaa0001", "v-1234.html")
	newFile := s.VersionFile(version)
	if newFile != filepath.Join(home, "pages", "p_aaaa0001", "versions", "v-1234.html") {
		t.Fatalf("version file = %s", newFile)
	}
	oldInfo, oldErr := os.Stat(oldFile)
	newInfo, newErr := os.Stat(newFile)
	if oldErr != nil || newErr != nil || !os.SameFile(oldInfo, newInfo) {
		t.Errorf("the version file should be a hard link of the old one: %v %v", oldErr, newErr)
	}
	if exists(t, filepath.Join(home, "state.json")) || exists(t, filepath.Join(home, "state.json.bak")) || !exists(t, filepath.Join(home, "state.json.migrated")) {
		t.Error("state.json should have become state.json.migrated and the backup should be gone")
	}
	for _, id := range []string{"p_aaaa0001", "p_bbbb0002"} {
		if !exists(t, pageFileOf(home, id)) {
			t.Errorf("no page file for %s", id)
		}
	}
	if s.Recovered() != "" {
		t.Errorf("recovered = %q", s.Recovered())
	}

	reopened, err := Open(home, nil)
	if err != nil || snapshot(t, reopened) != snapshot(t, s) {
		t.Fatalf("a restart after the migration: %v", err)
	}
}

func TestMigratingAgainAfterTheOldStateComesBack(t *testing.T) {
	t.Parallel()
	home := oldHome(t)
	first, err := Open(home, nil)
	if err != nil {
		t.Fatal(err)
	}
	mustComment(t, first, "p_aaaa0001", NewComment{Body: "made after the migration"})
	removed := mustOpenPage(t, first, "/x/c.html")

	// A rollback to the old fusen puts state.json back and the old fusen goes on using it.
	migrated := readFile(t, filepath.Join(home, "state.json.migrated"))
	rolledBack := strings.Replace(migrated, `"title": "A"`, `"title": "A, as the old fusen left it"`, 1)
	writeLegacy(t, home, rolledBack)

	again, err := Open(home, nil)
	if err != nil {
		t.Fatal(err)
	}
	page, _ := again.Page("p_aaaa0001")
	_, hasNewPage := again.Page(removed.ID)
	if page.Title != "A, as the old fusen left it" || hasNewPage || len(again.Pages()) != 2 || len(again.Threads("p_aaaa0001")) != 1 {
		t.Fatalf("the data is not the data of state.json: %+v %v", page, hasNewPage)
	}
	if exists(t, pageFileOf(home, removed.ID)) || exists(t, filepath.Join(home, "state.json")) {
		t.Error("the pages folder was not replaced, or state.json stayed")
	}
	if readFile(t, filepath.Join(home, "versions", "p_aaaa0001", "v-1234.html")) != "<p>published</p>" {
		t.Error("the old versions folder changed")
	}
	version, _ := again.LatestVersion("p_aaaa0001")
	if readFile(t, again.VersionFile(version)) != "<p>published</p>" {
		t.Error("the version file is not there again")
	}
}

func TestMigrationDropsAVersionWhoseFileIsGone(t *testing.T) {
	t.Parallel()
	home := oldHome(t)
	err := os.Remove(filepath.Join(home, "versions", "p_aaaa0001", "v-1234.html"))
	if err != nil {
		t.Fatal(err)
	}
	s, err := Open(home, nil)
	if err != nil {
		t.Fatal(err)
	}
	_, ok := s.LatestVersion("p_aaaa0001")
	if ok || len(s.Pages()) != 2 {
		t.Fatalf("the version stayed (%v) or pages were lost: %+v", ok, s.Pages())
	}
	if !strings.Contains(s.Recovered(), "version 3 of page p_aaaa0001 had no file") {
		t.Errorf("recovered = %q", s.Recovered())
	}
	if strings.Contains(readFile(t, pageFileOf(home, "p_aaaa0001")), `"versions"`) {
		t.Error("the version record is still in page.json")
	}
	if exists(t, filepath.Join(home, "state.json")) || !exists(t, filepath.Join(home, "state.json.migrated")) {
		t.Error("state.json should have become state.json.migrated")
	}
}

func TestMigrationFailsWhenAVersionFileCannotBeLinked(t *testing.T) {
	t.Parallel()
	home := oldHome(t)
	// A folder where the version file should be cannot be hard-linked, and that is not a missing file.
	versionFile := filepath.Join(home, "versions", "p_aaaa0001", "v-1234.html")
	err := os.Remove(versionFile)
	if err != nil {
		t.Fatal(err)
	}
	err = os.Mkdir(versionFile, 0o700)
	if err != nil {
		t.Fatal(err)
	}
	_, err = Open(home, nil)
	if err == nil || errors.Is(err, os.ErrNotExist) || !strings.Contains(err.Error(), "p_aaaa0001") {
		t.Fatalf("err = %v", err)
	}
	if !exists(t, filepath.Join(home, "state.json")) || exists(t, filepath.Join(home, "state.json.migrated")) {
		t.Error("state.json must stay while the migration has not worked")
	}
}

func TestMigrationSaysWhatItLeavesBehind(t *testing.T) {
	t.Parallel()
	home := t.TempDir()
	writeLegacy(t, home, `{"format": 2,
  "pages": {"p_1": {"id": "p_1", "file": "/x/a.html", "title": "A"}},
  "comments": {"c_1": {"id": "c_1", "pageId": "p_gone", "author": "user", "body": "x", "status": "posted"}}}`)
	s, err := Open(home, nil)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(s.Recovered(), "1 records") {
		t.Errorf("recovered = %q", s.Recovered())
	}
	_, err = os.ReadFile(filepath.Join(home, "state.json.migrated"))
	if err != nil {
		t.Fatal(err)
	}
}

func TestAnUnreadableOldStateFileStopsTheStart(t *testing.T) {
	t.Parallel()
	home := t.TempDir()
	writeLegacy(t, home, `{"pages": {`)
	_, err := Open(home, nil)
	if err == nil || !exists(t, filepath.Join(home, "state.json")) || exists(t, filepath.Join(home, "pages")) {
		t.Fatalf("err = %v", err)
	}
}
