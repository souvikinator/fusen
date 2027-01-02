package store

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// snapshot is the whole in-memory data as JSON, which is how two stores are compared.
func snapshot(t *testing.T, s *Store) string {
	t.Helper()
	s.mu.Lock()
	defer s.mu.Unlock()
	raw, err := json.Marshal(map[string]any{
		"format": s.data.Format, "pages": s.data.Pages, "comments": s.data.Comments, "versions": s.data.Versions,
		"shares": s.data.Shares, "gists": s.data.Gists, "cloudflare": s.data.Cloudflare, "places": s.data.Places,
		"copyPlaces": s.data.CopyPlaces,
	})
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}

func pageFileOf(home, pageID string) string { return filepath.Join(home, "pages", pageID, "page.json") }

func TestAChangeWritesOnlyTheFilesOfThePagesItTouched(t *testing.T) {
	t.Parallel()
	s, home := newStore(t)
	first := mustOpenPage(t, s, "/x/a.html")
	second := mustOpenPage(t, s, "/x/b.html")
	untouched, err := os.Stat(pageFileOf(home, first.ID))
	if err != nil {
		t.Fatal(err)
	}
	before := readFile(t, pageFileOf(home, first.ID))

	mustComment(t, s, second.ID, NewComment{Body: "only here"})

	after, err := os.Stat(pageFileOf(home, first.ID))
	if err != nil || !os.SameFile(untouched, after) || readFile(t, pageFileOf(home, first.ID)) != before {
		t.Errorf("the file of a page nobody touched was rewritten: %v", err)
	}
	if !strings.Contains(readFile(t, pageFileOf(home, second.ID)), "only here") {
		t.Error("the touched page was not saved")
	}
}

func TestEveryChangeIsOnDiskWhenItReturns(t *testing.T) {
	t.Parallel()
	s, home := newStore(t)
	a := mustOpenPage(t, s, "/x/a.html")
	b := mustOpenPage(t, s, "/x/b.html")
	var root, reply, guest Comment
	var share, otherShare Share
	soon := Time{time.Now().Add(time.Hour)}
	var handoff string

	steps := []struct {
		name string
		do   func() error
	}{
		{"OpenPage again", func() error { _, err := s.OpenPage(OpenRequest{File: "/x/a.html", Title: "A"}); return err }},
		{"AddComment", func() (err error) {
			root, err = s.AddComment(a.ID, NewComment{Body: "root", Author: AuthorUser, Anchor: Anchor(`{"quote":"x"}`)})
			return err
		}},
		{"AddComment as an ask", func() error {
			_, err := s.AddComment(a.ID, NewComment{Body: "ask", Author: AuthorUser, Ask: true})
			return err
		}},
		{"AddComment as a reply", func() (err error) {
			reply, err = s.AddComment(a.ID, NewComment{Body: "reply", ParentID: root.ID, Author: AuthorAgent})
			return err
		}},
		{"AddComment by a guest", func() (err error) {
			guest, err = s.AddComment(b.ID, NewComment{Body: "guest", Author: AuthorGuest, GuestID: "g1", Private: true})
			return err
		}},
		{"Reveal", func() error { _, err := s.Reveal(b.ID, guest.ID); return err }},
		{"Resolve", func() error { _, err := s.Resolve(a.ID, root.ID); return err }},
		{"Reopen", func() error { _, err := s.Reopen(a.ID, root.ID); return err }},
		{"TakePending", func() (err error) {
			handoff, _, err = s.TakePending([]string{a.ID, b.ID})
			return err
		}},
		{"Release", func() error { _, err := s.Release(handoff); return err }},
		{"TakePending again", func() (err error) {
			handoff, _, err = s.TakePending([]string{a.ID})
			return err
		}},
		{"Confirm", func() error { _, err := s.Confirm(handoff); return err }},
		{"AddVersion", func() error {
			_, _, err := s.AddVersion(NewVersion{PageID: a.ID, HTML: []byte("<p>1</p>"), Checksum: "c1"})
			return err
		}},
		{"AddVersion again", func() error {
			_, _, err := s.AddVersion(NewVersion{PageID: a.ID, HTML: []byte("<p>2</p>"), Checksum: "c2"})
			return err
		}},
		{"CreateShare", func() (err error) {
			share, err = s.CreateShare(a.ID, "t1", Origin{Network: "wifi"}, &soon)
			return err
		}},
		{"CreateShare on another page", func() (err error) {
			otherShare, err = s.CreateShare(b.ID, "t2", Origin{}, nil)
			return err
		}},
		{"SetShareExpiry", func() error { _, err := s.SetShareExpiry(share.ID, nil); return err }},
		{"RevokeShare", func() error { _, err := s.RevokeShare(share.ID); return err }},
		{"RevokeShare on another page", func() error { _, err := s.RevokeShare(otherShare.ID); return err }},
		{"PruneShares", func() error {
			pruned, err := s.PruneShares(time.Now().Add(time.Hour))
			if err == nil && pruned != 2 {
				t.Errorf("pruned %d links, want 2", pruned)
			}
			return err
		}},
		{"SetGist", func() error { return s.SetGist(Gist{PageID: a.ID, GistID: "g", Link: "https://gist"}) }},
		{"SetCloudflare", func() error { return s.SetCloudflare(Cloudflare{PageID: b.ID, Token: "tok", Link: "https://cf"}) }},
		{"DeleteComment", func() error { return s.DeleteComment(a.ID, reply.ID) }},
		{"DeleteCommentBy", func() error { return s.DeleteCommentBy(b.ID, "g1", guest.ID) }},
		{"ForgetGist", func() error { return s.ForgetGist(a.ID) }},
		{"ForgetCloudflare", func() error { return s.ForgetCloudflare(b.ID) }},
		{"RemovePage", func() error { return s.RemovePage(b.ID) }},
	}
	for _, step := range steps {
		err := step.do()
		if err != nil {
			t.Fatalf("%s: %v", step.name, err)
		}
		reopened, err := Open(home, nil)
		if err != nil {
			t.Fatalf("%s: reopen: %v", step.name, err)
		}
		got, want := snapshot(t, reopened), snapshot(t, s)
		if got != want {
			t.Fatalf("%s: after a restart the data is\n%s\nbut in memory it is\n%s", step.name, got, want)
		}
	}
}

func TestRemovingAPageDeletesItsFolderAndOnlyThat(t *testing.T) {
	t.Parallel()
	s, home := newStore(t)
	gone := mustOpenPage(t, s, "/x/a.html")
	kept := mustOpenPage(t, s, "/x/b.html")
	_, _, err := s.AddVersion(NewVersion{PageID: gone.ID, HTML: []byte("<p>1</p>")})
	if err != nil {
		t.Fatal(err)
	}
	stranger := filepath.Join(home, "pages", "p_stranger")
	err = os.MkdirAll(stranger, 0o700)
	if err != nil {
		t.Fatal(err)
	}

	err = s.RemovePage("p_stranger")
	if !errors.Is(err, ErrNoPage) {
		t.Fatalf("removing a page the store does not have: %v", err)
	}
	err = s.RemovePage("../pages")
	if !errors.Is(err, ErrNoPage) {
		t.Fatalf("removing a path: %v", err)
	}
	_, err = os.Stat(stranger)
	if err != nil {
		t.Fatalf("a folder the store does not know was touched: %v", err)
	}

	err = s.RemovePage(gone.ID)
	if err != nil {
		t.Fatal(err)
	}
	_, err = os.Stat(filepath.Join(home, "pages", gone.ID))
	if !errors.Is(err, os.ErrNotExist) {
		t.Errorf("the page's folder is still there: %v", err)
	}
	_, err = os.Stat(pageFileOf(home, kept.ID))
	if err != nil {
		t.Errorf("another page's file is gone: %v", err)
	}
}

func TestAVersionThatCannotBeSavedLeavesNoFileBehind(t *testing.T) {
	t.Parallel()
	s, home := newStore(t)
	page := mustOpenPage(t, s, "/x/a.html")
	blockSaving(t, home, page.ID)
	_, _, err := s.AddVersion(NewVersion{PageID: page.ID, HTML: []byte("<p>1</p>")})
	if err == nil {
		t.Fatal("a version that could not be saved was accepted")
	}
	files, globErr := filepath.Glob(filepath.Join(home, "pages", page.ID, "versions", "*"))
	if globErr != nil || len(files) != 0 {
		t.Errorf("files left behind: %v %v", files, globErr)
	}
	_, ok := s.LatestVersion(page.ID)
	if ok {
		t.Error("the unsaved version is in memory")
	}
}

func TestAddVersionNeedsAPage(t *testing.T) {
	t.Parallel()
	s, home := newStore(t)
	_, _, err := s.AddVersion(NewVersion{PageID: "p_none", HTML: []byte("x")})
	entries, dirErr := os.ReadDir(home)
	if !errors.Is(err, ErrNoPage) || dirErr != nil || len(entries) != 0 {
		t.Fatalf("err=%v entries=%v %v", err, entries, dirErr)
	}
}
