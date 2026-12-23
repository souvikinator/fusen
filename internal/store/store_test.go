package store

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func newStore(t *testing.T) (s *Store, dir string) {
	t.Helper()
	dir = t.TempDir()
	s, err := Open(dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	return s, dir
}

func mustOpenPage(t *testing.T, s *Store, file string) Page {
	t.Helper()
	page, err := s.OpenPage(OpenRequest{File: file})
	if err != nil {
		t.Fatal(err)
	}
	return page
}

func mustDeliver(t *testing.T, s *Store, pageID string) {
	t.Helper()
	handoffID, _, err := s.TakePending([]string{pageID})
	if err != nil {
		t.Fatal(err)
	}
	_, err = s.Confirm(handoffID)
	if err != nil {
		t.Fatal(err)
	}
}

func mustComment(t *testing.T, s *Store, pageID string, input NewComment) Comment {
	t.Helper()
	if input.Author == "" {
		input.Author = AuthorUser
	}
	comment, err := s.AddComment(pageID, input)
	if err != nil {
		t.Fatal(err)
	}
	return comment
}

func TestAStateFileWithAPageStatusStillLoads(t *testing.T) {
	t.Parallel()
	home := t.TempDir()
	old := `{"pages": {"p_1": {"id": "p_1", "file": "/x/r.html", "title": "R", "status": "done"}}, "comments": {}}`
	writeLegacy(t, home, old)
	s, err := Open(home, nil)
	if err != nil {
		t.Fatal(err)
	}
	page, ok := s.Page("p_1")
	if !ok || page.Title != "R" {
		t.Fatalf("page = %+v", page)
	}
}

func TestLoadsTheJavaScriptStateFile(t *testing.T) {
	t.Parallel()
	home := t.TempDir()
	legacy := `{
  "pages": {"p_1a2b3c4d": {"id": "p_1a2b3c4d", "file": "/x/r.html", "cwd": "/x", "session": null,
    "agent": "claude", "title": "R", "status": "review",
    "createdAt": "2026-10-30T09:13:22.195Z", "updatedAt": "2026-10-30T09:13:22.195Z"}},
  "comments": {"c_00000001": {"id": "c_00000001", "pageId": "p_1a2b3c4d", "parentId": null,
    "author": "user", "body": "hi", "anchor": {"quote": "p99"}, "status": "sent",
    "createdAt": "2026-10-30T09:14:00.000Z", "sentAt": "2026-10-30T09:15:00.000Z"}}
}`
	writeLegacy(t, home, legacy)
	s, err := Open(home, nil)
	if err != nil {
		t.Fatal(err)
	}
	page, ok := s.Page("p_1a2b3c4d")
	if !ok || page.Agent != "claude" || page.Session != "" {
		t.Fatalf("page = %+v", page)
	}
	threads := s.Threads("p_1a2b3c4d")
	if len(threads) != 1 || string(threads[0].Anchor) != `{"quote": "p99"}` {
		t.Fatalf("threads = %+v", threads)
	}

	raw, err := json.Marshal(threads[0])
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{
		`"parentId":null`, `"createdAt":"2026-10-30T09:14:00.000Z"`, `"replies":[]`, `"sentAt":"2026-10-30T09:15:00.000Z"`,
	} {
		if !strings.Contains(string(raw), want) {
			t.Errorf("JSON %s lacks %s", raw, want)
		}
	}
}

func TestSavesPrivatelyAndReloads(t *testing.T) {
	t.Parallel()
	s, dir := newStore(t)
	page := mustOpenPage(t, s, filepath.Join(dir, "a.html"))
	mustComment(t, s, page.ID, NewComment{Body: "x"})

	file := filepath.Join(dir, "pages", page.ID, "page.json")
	info, err := os.Stat(file)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Errorf("page file mode = %v, want 0600", info.Mode().Perm())
	}
	info, err = os.Stat(filepath.Dir(file))
	if err != nil || info.Mode().Perm() != 0o700 {
		t.Errorf("page folder: %v %v", info, err)
	}
	again, err := Open(dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	got := again.Threads(page.ID)
	if len(got) != 1 || got[0].Body != "x" {
		t.Fatalf("reloaded threads = %+v", got)
	}
}

func TestABrokenPageFileIsSetAsideAndTheOthersLoad(t *testing.T) {
	t.Parallel()
	s, dir := newStore(t)
	first := mustOpenPage(t, s, filepath.Join(dir, "a.html"))
	second := mustOpenPage(t, s, filepath.Join(dir, "b.html"))
	broken := filepath.Join(dir, "pages", second.ID, "page.json")
	err := os.WriteFile(broken, []byte(`{"format": 3, "page": {`), 0o600)
	if err != nil {
		t.Fatal(err)
	}
	reopened, err := Open(dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	_, ok := reopened.Page(first.ID)
	if !ok || len(reopened.Pages()) != 1 {
		t.Fatalf("the other page did not load: %+v", reopened.Pages())
	}
	if !strings.Contains(reopened.Recovered(), second.ID) {
		t.Errorf("recovered note = %q", reopened.Recovered())
	}
	aside, err := filepath.Glob(broken + ".broken-*")
	if err != nil || len(aside) != 1 {
		t.Errorf("the broken file should be kept aside: %v %v", aside, err)
	}
	_, err = os.Stat(broken)
	if !errors.Is(err, os.ErrNotExist) {
		t.Errorf("the broken file is still in place: %v", err)
	}

	again, err := Open(dir, nil)
	if err != nil || len(again.Pages()) != 1 || again.Recovered() != "" {
		t.Fatalf("the start after a recovery: %v, %q", err, again.Recovered())
	}
}

func TestAPageFileInTheWrongFolderIsSetAside(t *testing.T) {
	t.Parallel()
	s, dir := newStore(t)
	page := mustOpenPage(t, s, filepath.Join(dir, "a.html"))
	other := filepath.Join(dir, "pages", "p_other")
	err := os.MkdirAll(other, 0o700)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(filepath.Join(dir, "pages", page.ID, "page.json"))
	if err != nil {
		t.Fatal(err)
	}
	err = os.WriteFile(filepath.Join(other, "page.json"), raw, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	reopened, err := Open(dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(reopened.Pages()) != 1 || reopened.Recovered() == "" {
		t.Fatalf("pages = %+v, note = %q", reopened.Pages(), reopened.Recovered())
	}
}

func TestAChangeThatCannotBeSavedIsUndoneForThatPageOnly(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	announced := 0
	s, err := Open(dir, func(string) { announced++ })
	if err != nil {
		t.Fatal(err)
	}
	stuck := mustOpenPage(t, s, filepath.Join(dir, "a.html"))
	fine := mustOpenPage(t, s, filepath.Join(dir, "b.html"))
	kept := mustComment(t, s, stuck.ID, NewComment{Body: "kept"})
	mustComment(t, s, stuck.ID, NewComment{Body: "ask", Ask: true})
	mustComment(t, s, fine.ID, NewComment{Body: "ask", Ask: true})
	before := announced

	blockSaving(t, dir, stuck.ID)
	changed := s.Changed()
	_, err = s.AddComment(stuck.ID, NewComment{Body: "lost", Author: AuthorUser})
	if err == nil {
		t.Fatal("a comment that could not be saved was accepted")
	}
	err = s.DeleteComment(stuck.ID, kept.ID)
	if err == nil {
		t.Fatal("a delete that could not be saved was accepted")
	}
	threads := s.Threads(stuck.ID)
	if len(threads) != 2 || threads[0].ID != kept.ID {
		t.Fatalf("threads after the failed saves = %+v", threads)
	}
	select {
	case <-changed:
		t.Error("a change that did not happen was announced")
	default:
	}
	if announced != before {
		t.Errorf("onChange ran %d more times for changes that did not happen", announced-before)
	}

	_, _, err = s.TakePending([]string{stuck.ID, fine.ID})
	if err == nil {
		t.Fatal("a hand-over that could not be saved everywhere was accepted")
	}
	for _, comment := range s.Threads(stuck.ID) {
		if comment.HandoffID != "" {
			t.Errorf("the page that failed to save was handed over: %+v", comment)
		}
	}
	handed := s.Threads(fine.ID)[0]
	if handed.HandoffID == "" {
		t.Error("the page that saved was undone with the one that did not")
	}
	raw, err := os.ReadFile(filepath.Join(dir, "pages", fine.ID, "page.json"))
	if err != nil {
		t.Fatal(err)
	}
	onDisk, err := decodePage(raw, fine.ID)
	if err != nil || onDisk.Comments[0].HandoffID != handed.HandoffID {
		t.Errorf("the saved page on disk = %+v (%v), in memory %+v", onDisk, err, handed)
	}

	unblockSaving(t, dir, stuck.ID)
	mustComment(t, s, stuck.ID, NewComment{Body: "saved"})
	reopened, err := Open(dir, nil)
	if err != nil || len(reopened.Threads(stuck.ID)) != 3 {
		t.Fatalf("after saving worked again: %v", err)
	}
}

// blockSaving puts a folder where a page's file goes, so the page cannot be saved.
func blockSaving(t *testing.T, home, pageID string) {
	t.Helper()
	file := filepath.Join(home, "pages", pageID, "page.json")
	err := os.Remove(file)
	if err != nil {
		t.Fatal(err)
	}
	err = os.MkdirAll(filepath.Join(file, "in the way"), 0o700)
	if err != nil {
		t.Fatal(err)
	}
}

func unblockSaving(t *testing.T, home, pageID string) {
	t.Helper()
	err := os.RemoveAll(filepath.Join(home, "pages", pageID, "page.json"))
	if err != nil {
		t.Fatal(err)
	}
}

func TestReopeningAFileKeepsItsPageAndThreads(t *testing.T) {
	t.Parallel()
	s, dir := newStore(t)
	file := filepath.Join(dir, "a.html")
	first := mustOpenPage(t, s, file)
	mustComment(t, s, first.ID, NewComment{Body: "keep me"})
	second, err := s.OpenPage(OpenRequest{File: file, Title: "New title"})
	if err != nil {
		t.Fatal(err)
	}
	if second.ID != first.ID || second.Title != "New title" {
		t.Fatalf("reopened = %+v", second)
	}
	if len(s.Threads(first.ID)) != 1 {
		t.Fatal("threads lost on reopen")
	}
}

func TestAPageBelongsToTheSessionThatOpenedItAndNoOtherSessionSeesIt(t *testing.T) {
	t.Parallel()
	s, dir := newStore(t)
	mine, err := s.OpenPage(OpenRequest{File: filepath.Join(dir, "a.html"), Session: "s1"})
	if err != nil {
		t.Fatal(err)
	}
	_, err = s.OpenPage(OpenRequest{File: filepath.Join(dir, "b.html"), Session: "s2"})
	if err != nil {
		t.Fatal(err)
	}
	mustOpenPage(t, s, filepath.Join(dir, "c.html"))

	pages := s.PagesOfSession("s1")
	if len(pages) != 1 || pages[0].ID != mine.ID {
		t.Fatalf("pages of s1: %+v", pages)
	}
	if len(s.PagesOfSession("s3")) != 0 {
		t.Fatal("a session got a page it did not open")
	}
}

func TestRepliesHangOffTheRootAndReopenResolvedThreads(t *testing.T) {
	t.Parallel()
	s, dir := newStore(t)
	page := mustOpenPage(t, s, filepath.Join(dir, "a.html"))
	root := mustComment(t, s, page.ID, NewComment{Body: "root", Anchor: Anchor(`{"quote":"q"}`), Ask: true})
	mustDeliver(t, s, page.ID)
	agentReply := mustComment(t, s, page.ID, NewComment{Body: "done", ParentID: root.ID, Author: AuthorAgent})
	if agentReply.Status != CommentPosted || agentReply.Anchor != nil || agentReply.AskID != root.ID {
		t.Fatalf("agent reply = %+v", agentReply)
	}
	nested := mustComment(t, s, page.ID, NewComment{Body: "and?", ParentID: agentReply.ID})
	if string(nested.ParentID) != root.ID {
		t.Fatalf("nested parent = %s", nested.ParentID)
	}

	_, err := s.Resolve(page.ID, nested.ID)
	if err != nil {
		t.Fatal(err)
	}
	got, _ := s.Comment(root.ID)
	if got.Status != CommentResolved {
		t.Fatalf("resolve via a reply should close the root, got %s", got.Status)
	}
	mustComment(t, s, page.ID, NewComment{Body: "I disagree", ParentID: root.ID, Author: AuthorGuest, GuestID: "g"})
	got, _ = s.Comment(root.ID)
	if got.Status != CommentResolved {
		t.Fatalf("a collaborator's reply re-opened a thread the user resolved: %s", got.Status)
	}
	mustComment(t, s, page.ID, NewComment{Body: "one more thing", ParentID: root.ID, Author: AuthorUser})
	got, _ = s.Comment(root.ID)
	if got.Status != CommentDelivered || got.ResolvedAt != nil {
		t.Fatalf("a user reply should reopen the thread, got %+v", got)
	}

	otherPage := mustOpenPage(t, s, filepath.Join(dir, "b.html"))
	_, err = s.AddComment(otherPage.ID, NewComment{Body: "x", ParentID: root.ID, Author: AuthorUser})
	if !errors.Is(err, ErrBadParent) {
		t.Fatalf("a reply across pages: err = %v", err)
	}
}

func TestAThreadResolvedBeforeTheAgentHadItWaitsAgainWhenReopened(t *testing.T) {
	t.Parallel()
	s, dir := newStore(t)
	page := mustOpenPage(t, s, filepath.Join(dir, "a.html"))
	root := mustComment(t, s, page.ID, NewComment{Body: "root", Ask: true})
	handoffID, taken, err := s.TakePending([]string{page.ID})
	if err != nil || len(taken) != 1 {
		t.Fatalf("take: %+v %v", taken, err)
	}
	resolved, err := s.Resolve(page.ID, root.ID)
	if err != nil || resolved.HandoffID != "" || resolved.HandedAt != nil {
		t.Fatalf("resolved = %+v %v", resolved, err)
	}
	confirmed, err := s.Confirm(handoffID)
	if err != nil || confirmed != 0 {
		t.Fatalf("a resolved comment was confirmed as delivered: %d %v", confirmed, err)
	}

	mustComment(t, s, page.ID, NewComment{Body: "actually, no", ParentID: root.ID})
	got, _ := s.Comment(root.ID)
	if got.Status != CommentSent {
		t.Fatalf("re-opened as %s, want sent: no agent has it", got.Status)
	}
	_, taken, err = s.TakePending([]string{page.ID})
	if err != nil || len(taken) != 1 || taken[0].ID != root.ID {
		t.Fatalf("the re-opened comment was not handed out: %+v %v", taken, err)
	}
}

func TestAFollowUpInAResolvedThreadWaitsUntilItIsReopened(t *testing.T) {
	t.Parallel()
	s, dir := newStore(t)
	page := mustOpenPage(t, s, filepath.Join(dir, "a.html"))
	root := mustComment(t, s, page.ID, NewComment{Body: "root", Ask: true})
	handoffID, _, err := s.TakePending([]string{page.ID})
	if err != nil {
		t.Fatal(err)
	}
	_, err = s.Confirm(handoffID)
	if err != nil {
		t.Fatal(err)
	}
	followUp := mustComment(t, s, page.ID, NewComment{Body: "and this?", Ask: true, ParentID: root.ID})
	_, err = s.Resolve(page.ID, root.ID)
	if err != nil {
		t.Fatal(err)
	}

	_, taken, err := s.TakePending([]string{page.ID})
	if err != nil || len(taken) != 0 {
		t.Fatalf("the agent got a follow-up from a resolved thread: %+v %v", taken, err)
	}
	_, err = s.Reopen(page.ID, root.ID)
	if err != nil {
		t.Fatal(err)
	}
	_, taken, err = s.TakePending([]string{page.ID})
	if err != nil || len(taken) != 1 || taken[0].ID != followUp.ID {
		t.Errorf("after reopening, the agent got %+v %v, want the follow-up", taken, err)
	}
}

func TestAsksGoOutAtOnceAndTakingDeliversOnce(t *testing.T) {
	t.Parallel()
	s, dir := newStore(t)
	page := mustOpenPage(t, s, filepath.Join(dir, "a.html"))
	mustComment(t, s, page.ID, NewComment{Body: "one", Ask: true})
	mustComment(t, s, page.ID, NewComment{Body: "two", Ask: true, Private: true})
	mustComment(t, s, page.ID, NewComment{Body: "just a note"})
	mustComment(t, s, page.ID, NewComment{Body: "a guest", Author: AuthorGuest, GuestID: "g"})

	var wg sync.WaitGroup
	results := make(chan int, 8)
	for range 8 {
		wg.Go(func() {
			_, taken, err := s.TakePending([]string{page.ID})
			if err != nil {
				t.Error(err)
			}
			results <- len(taken)
		})
	}
	wg.Wait()
	close(results)
	total := 0
	for n := range results {
		total += n
	}
	if total != 2 {
		t.Fatalf("delivered %d comments across takers, want exactly 2", total)
	}
}

func TestHandOversAreConfirmedOrHandedOutAgain(t *testing.T) {
	t.Parallel()
	s, dir := newStore(t)
	page := mustOpenPage(t, s, filepath.Join(dir, "a.html"))
	comment := mustComment(t, s, page.ID, NewComment{Body: "one", Ask: true})
	take := func() (string, int) {
		t.Helper()
		id, taken, takeErr := s.TakePending([]string{page.ID})
		if takeErr != nil {
			t.Fatal(takeErr)
		}
		return id, len(taken)
	}
	status := func() CommentStatus {
		got, _ := s.Comment(comment.ID)
		return got.Status
	}

	first, n := take()
	if n != 1 || first == "" || status() != CommentSent {
		t.Fatalf("first take: %q %d %s", first, n, status())
	}
	_, again := take()
	if again != 0 {
		t.Fatal("a hand-over in flight was handed out twice")
	}
	released, err := s.Release(first)
	if err != nil || released != 1 {
		t.Fatalf("release: %d %v", released, err)
	}
	second, n := take()
	if n != 1 || second == first {
		t.Fatalf("after release: %q %d", second, n)
	}

	s.mu.Lock()
	old := Time{time.Now().Add(-HandoffLease - time.Second)}
	s.data.Comments[comment.ID].HandedAt = &old
	s.mu.Unlock()
	third, n := take()
	if n != 1 {
		t.Fatal("an expired hand-over was not handed out again")
	}
	late, err := s.Confirm(second)
	if err != nil || late != 0 {
		t.Errorf("a confirm after the lease ran out counted: %d %v", late, err)
	}
	confirmed, err := s.Confirm(third)
	if err != nil || confirmed != 1 || status() != CommentDelivered {
		t.Fatalf("confirm: %d %v %s", confirmed, err, status())
	}
	_, n = take()
	if n != 0 {
		t.Error("a delivered comment was handed out again")
	}
}

func TestChangesAreAnnouncedAfterTheLockIsReleased(t *testing.T) {
	t.Parallel()
	var s *Store
	var touched []string
	s, err := Open(t.TempDir(), func(pageID string) {
		_, _ = s.Page(pageID)
		touched = append(touched, pageID)
	})
	if err != nil {
		t.Fatal(err)
	}
	changed := s.Changed()
	page := mustOpenPage(t, s, "/x/a.html")
	select {
	case <-changed:
	case <-time.After(time.Second):
		t.Fatal("Changed() did not fire")
	}
	if len(touched) != 1 || touched[0] != page.ID {
		t.Fatalf("touched = %v", touched)
	}
}

func TestVersionsCountUpAndSharesExpire(t *testing.T) {
	t.Parallel()
	s, dir := newStore(t)
	page := mustOpenPage(t, s, filepath.Join(dir, "a.html"))
	_, ok := s.LatestVersion(page.ID)
	if ok {
		t.Fatal("a page has a latest version before publishing")
	}
	first, leftover, err := s.AddVersion(NewVersion{PageID: page.ID, HTML: []byte("<p>one</p>")})
	if err != nil || leftover != nil {
		t.Fatalf("first version: %v %v", leftover, err)
	}
	firstFile := filepath.Join(dir, "pages", page.ID, "versions", first.File)
	if first.File != filepath.Base(first.File) || readFile(t, firstFile) != "<p>one</p>" || s.VersionFile(first) != firstFile {
		t.Fatalf("the version file: %+v at %s", first, s.VersionFile(first))
	}
	_, leftover, err = s.AddVersion(NewVersion{PageID: page.ID, HTML: []byte("<p>two</p>"), Checksum: "ab"})
	if err != nil || leftover != nil {
		t.Fatalf("a new version should replace the old one: %v %v", leftover, err)
	}
	_, statErr := os.Stat(firstFile)
	if !errors.Is(statErr, os.ErrNotExist) {
		t.Errorf("the replaced version file is still there: %v", statErr)
	}
	latest, ok := s.LatestVersion(page.ID)
	if !ok || latest.Number != 2 || readFile(t, s.VersionFile(latest)) != "<p>two</p>" || latest.Checksum != "ab" || latest.Bytes != 10 {
		t.Fatalf("latest = %+v %v", latest, ok)
	}

	share := func(token string, expiresAt *Time) Share {
		t.Helper()
		made, createErr := s.CreateShare(page.ID, token, Origin{}, expiresAt)
		if createErr != nil {
			t.Fatal(createErr)
		}
		return made
	}
	soon := Time{time.Now().Add(time.Hour)}
	extended := share("extend-token", &soon)
	updated, err := s.SetShareExpiry(extended.ID, nil)
	if err != nil || updated.ExpiresAt != nil {
		t.Fatalf("extend a link: %+v %v", updated, err)
	}
	_, err = s.RevokeShare(extended.ID)
	if err != nil {
		t.Fatal(err)
	}
	_, err = s.SetShareExpiry(extended.ID, &soon)
	if !errors.Is(err, ErrShareClosed) {
		t.Fatalf("a turned-off link came back: %v", err)
	}

	past := Time{time.Now().Add(-time.Minute)}
	expired := share("old-token", &past)
	live := share("live-token", nil)
	_, err = s.ShareByToken("old-token")
	if !errors.Is(err, ErrShareClosed) {
		t.Fatalf("expired link: %v", err)
	}
	got, err := s.ShareByToken("live-token")
	if err != nil || got.ID != live.ID {
		t.Fatalf("live link: %+v %v", got, err)
	}
	_, err = s.ShareByToken("live-toke")
	if !errors.Is(err, ErrNoShare) {
		t.Fatalf("near miss: %v", err)
	}
	_, err = s.ShareByToken("")
	if !errors.Is(err, ErrNoShare) {
		t.Fatalf("empty token: %v", err)
	}
	shares := s.Shares(page.ID)
	if len(shares) != 1 || shares[0].ID != live.ID {
		t.Fatalf("active shares = %+v (expired %s)", shares, expired.ID)
	}
	_, err = s.RevokeShare(live.ID)
	if err != nil {
		t.Fatal(err)
	}
	_, err = s.ShareByToken("live-token")
	if !errors.Is(err, ErrShareClosed) {
		t.Fatalf("revoked link: %v", err)
	}
}

func TestPruneSharesForgetsOnlyLinksThatEndedBeforeTheCutoff(t *testing.T) {
	t.Parallel()
	s, dir := newStore(t)
	page := mustOpenPage(t, s, filepath.Join(dir, "a.html"))
	longAgo := Time{Time: time.Now().Add(-48 * time.Hour)}
	lately := Time{Time: time.Now().Add(-time.Minute)}
	share := func(token string, expiresAt *Time) Share {
		t.Helper()
		made, err := s.CreateShare(page.ID, token, Origin{}, expiresAt)
		if err != nil {
			t.Fatal(err)
		}
		return made
	}
	old := share("expired-long-ago", &longAgo)
	recent := share("expired-lately", &lately)
	live := share("never-expires", nil)
	revoked := share("turned-off-now", nil)
	_, err := s.RevokeShare(revoked.ID)
	if err != nil {
		t.Fatal(err)
	}

	pruned, err := s.PruneShares(time.Now().Add(-24 * time.Hour))
	if err != nil || pruned != 1 {
		t.Fatalf("pruned %d links (%v), want only the one that ended long ago", pruned, err)
	}
	for _, kept := range []Share{recent, live, revoked} {
		_, err = s.RevokeShare(kept.ID)
		if errors.Is(err, ErrNoShare) {
			t.Errorf("the link %s was forgotten", kept.Token)
		}
	}
	_, err = s.RevokeShare(old.ID)
	if !errors.Is(err, ErrNoShare) {
		t.Errorf("the link that ended long ago is still known: %v", err)
	}
}

func TestOnlyTheOwnerAsksTheAgent(t *testing.T) {
	t.Parallel()
	s, dir := newStore(t)
	page := mustOpenPage(t, s, filepath.Join(dir, "a.html"))
	for _, author := range []Author{AuthorGuest, AuthorAgent} {
		_, err := s.AddComment(page.ID, NewComment{Body: "do it", Author: author, GuestID: "g", Ask: true})
		if !errors.Is(err, ErrNotAsker) {
			t.Errorf("%s asked the agent: %v", author, err)
		}
	}
	posted := mustComment(t, s, page.ID, NewComment{Body: "just a note"})
	if posted.Status != CommentPosted || posted.IsAsk() {
		t.Fatalf("a plain comment = %+v", posted)
	}
	_, taken, err := s.TakePending([]string{page.ID})
	if err != nil || len(taken) != 0 {
		t.Fatalf("the agent got comments nobody asked it: %+v %v", taken, err)
	}
}

func TestPrivateAnswersFollowTheirQuestionUntilRevealed(t *testing.T) {
	t.Parallel()
	s, dir := newStore(t)
	page := mustOpenPage(t, s, filepath.Join(dir, "a.html"))
	root := mustComment(t, s, page.ID, NewComment{Body: "Why 40ms?", Author: AuthorGuest, GuestID: "g"})
	public := mustComment(t, s, page.ID, NewComment{Body: "Check it", ParentID: root.ID, Ask: true})
	private := mustComment(t, s, page.ID, NewComment{Body: "Is Ana right?", ParentID: root.ID, Ask: true, Private: true})
	mustDeliver(t, s, page.ID)

	toPublic := mustComment(t, s, page.ID, NewComment{Body: "Checked", ParentID: public.ID, Author: AuthorAgent})
	toPrivate := mustComment(t, s, page.ID, NewComment{Body: "She is", ParentID: private.ID, Author: AuthorAgent})
	toThread := mustComment(t, s, page.ID, NewComment{Body: "Also", ParentID: root.ID, Author: AuthorAgent})
	if toPublic.AskID != public.ID || toPublic.Private {
		t.Errorf("answer to the public question = %+v", toPublic)
	}
	if toPrivate.AskID != private.ID || !toPrivate.Private {
		t.Errorf("answer to the private question = %+v", toPrivate)
	}
	if toThread.AskID != private.ID || !toThread.Private {
		t.Errorf("an answer to the thread should go with its latest question: %+v", toThread)
	}

	revealed, err := s.Reveal(page.ID, toPrivate.ID)
	if err != nil || revealed.Private {
		t.Fatalf("reveal: %+v %v", revealed, err)
	}
	asked, _ := s.Comment(private.ID)
	other, _ := s.Comment(toThread.ID)
	if asked.Private || !other.Private {
		t.Errorf("reveal should show the answer with its question only: question %+v, other %+v", asked, other)
	}
	_, err = s.Reveal(page.ID, "c_missing")
	if !errors.Is(err, ErrNoComment) {
		t.Errorf("reveal a missing comment: %v", err)
	}
}

func TestAPrivateThreadKeepsItsRepliesPrivate(t *testing.T) {
	t.Parallel()
	s, dir := newStore(t)
	page := mustOpenPage(t, s, filepath.Join(dir, "a.html"))
	root := mustComment(t, s, page.ID, NewComment{Body: "Only us", Ask: true, Private: true})
	mustDeliver(t, s, page.ID)
	answer := mustComment(t, s, page.ID, NewComment{Body: "Sure", ParentID: root.ID, Author: AuthorAgent})
	note := mustComment(t, s, page.ID, NewComment{Body: "noted", ParentID: root.ID})
	if !answer.Private || !note.Private {
		t.Fatalf("replies in a private thread: %+v %+v", answer, note)
	}
	_, err := s.Reveal(page.ID, answer.ID)
	if err != nil {
		t.Fatal(err)
	}
	opened, _ := s.Comment(root.ID)
	kept, _ := s.Comment(note.ID)
	if opened.Private || !kept.Private {
		t.Errorf("revealing an answer should show its thread and keep the rest: root %+v, note %+v", opened, kept)
	}
}

func TestReopenTakesAThreadBackToWhereItWas(t *testing.T) {
	t.Parallel()
	s, dir := newStore(t)
	page := mustOpenPage(t, s, filepath.Join(dir, "a.html"))
	posted := mustComment(t, s, page.ID, NewComment{Body: "note"})
	asked := mustComment(t, s, page.ID, NewComment{Body: "do it", Ask: true})
	mustDeliver(t, s, page.ID)
	for id, want := range map[string]CommentStatus{posted.ID: CommentPosted, asked.ID: CommentDelivered} {
		_, err := s.Resolve(page.ID, id)
		if err != nil {
			t.Fatal(err)
		}
		reopened, err := s.Reopen(page.ID, id)
		if err != nil || reopened.Status != want || reopened.ResolvedAt != nil {
			t.Errorf("reopened %s as %+v (%v), want %s", id, reopened, err, want)
		}
	}
	_, err := s.Reopen(page.ID, "c_missing")
	if !errors.Is(err, ErrNoComment) {
		t.Errorf("reopen a missing comment: %v", err)
	}
}

func TestOldDraftsLoadAsPrivateNotes(t *testing.T) {
	t.Parallel()
	home := t.TempDir()
	old := `{
  "pages": {"p_1a2b3c4d": {"id": "p_1a2b3c4d", "file": "/x/r.html", "cwd": "/x", "session": null, "agent": null,
    "title": "R", "status": "review", "createdAt": "2026-10-30T09:13:22.195Z", "updatedAt": "2026-10-30T09:13:22.195Z"}},
  "comments": {
    "c_00000001": {"id": "c_00000001", "pageId": "p_1a2b3c4d", "parentId": null, "author": "user", "body": "mine",
      "anchor": null, "status": "draft", "createdAt": "2026-10-30T09:14:00.000Z"},
    "c_00000002": {"id": "c_00000002", "pageId": "p_1a2b3c4d", "parentId": null, "author": "guest", "body": "theirs",
      "anchor": null, "status": "draft", "guestId": "g", "createdAt": "2026-10-30T09:15:00.000Z"},
    "c_00000003": {"id": "c_00000003", "pageId": "p_1a2b3c4d", "parentId": "c_00000002", "author": "agent",
      "body": "ok", "anchor": null, "status": "delivered", "createdAt": "2026-10-30T09:16:00.000Z"}}
}`
	writeLegacy(t, home, old)
	s, err := Open(home, nil)
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]struct {
		status  CommentStatus
		private bool
	}{
		"c_00000001": {CommentPosted, true},
		"c_00000002": {CommentPosted, false},
		"c_00000003": {CommentPosted, false},
	}
	for id, w := range want {
		got, ok := s.Comment(id)
		if !ok || got.Status != w.status || got.Private != w.private {
			t.Errorf("%s = %+v, want %s private=%v", id, got, w.status, w.private)
		}
	}
}
