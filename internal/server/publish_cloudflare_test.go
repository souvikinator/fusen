package server

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"maps"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"golang.org/x/net/websocket"

	"github.com/souvikinator/fusen/internal/cloudflare"
	"github.com/souvikinator/fusen/internal/config"
	"github.com/souvikinator/fusen/internal/people"
	"github.com/souvikinator/fusen/internal/sessions"
	"github.com/souvikinator/fusen/internal/store"
)

var fakeWorkers atomic.Int64

type fakeWorker struct {
	t        *testing.T
	url      string
	instance int64

	mu      sync.Mutex
	pages   map[string]fakePage
	expiry  map[string]any
	phones  map[string]string
	deleted []string
	inbox   []cloudflare.Entry
	acks    []int64
	pushed  map[string][]store.Thread
	agents  map[string]cloudflare.Agent
	limits  config.Limits
	// asked is the last sync's request.
	asked     cloudflare.SyncRequest
	sockets   []*websocket.Conn
	failSyncs int
	// isOld is a Worker from before pages had files.
	isOld bool
	// midSync, when set, runs once, while the next sync is on its way.
	midSync func()
	forgot  bool
	knocks  int
	// blobs are the Worker's files, by page, kind and id. Like the real one, it takes no list that names another.
	blobs  map[string][]byte
	places map[string]map[string]store.Place
	// lacking is a page the Worker answers as missing a file of, once; failBlobs fails every request for a file.
	lacking   string
	failBlobs bool
}

func (f *fakeWorker) redeploy() {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.instance = fakeWorkers.Add(1)
	f.pages, f.inbox, f.acks, f.pushed = map[string]fakePage{}, nil, nil, map[string][]store.Thread{}
}

type fakePage struct {
	meta    map[string]any
	shell   string
	content string
}

func newFakeWorker(t *testing.T) *fakeWorker {
	t.Helper()
	fake := &fakeWorker{
		t: t, instance: fakeWorkers.Add(1),
		pages: map[string]fakePage{}, expiry: map[string]any{}, pushed: map[string][]store.Thread{},
		phones: map[string]string{}, agents: map[string]cloudflare.Agent{},
		blobs: map[string][]byte{}, places: map[string]map[string]store.Place{},
	}
	srv := httptest.NewServer(fake)
	t.Cleanup(srv.Close)
	t.Cleanup(fake.hangUp)
	fake.url = srv.URL
	return fake
}

func (f *fakeWorker) listen(conn *websocket.Conn) {
	f.mu.Lock()
	f.sockets = append(f.sockets, conn)
	f.mu.Unlock()
	defer func() {
		f.mu.Lock()
		defer f.mu.Unlock()
		f.sockets = slices.DeleteFunc(f.sockets, func(open *websocket.Conn) bool { return open == conn })
	}()
	for {
		var message string
		if websocket.Message.Receive(conn, &message) != nil {
			return
		}
	}
}

func (f *fakeWorker) listeners() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.sockets)
}

func (f *fakeWorker) tellInbox() {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, conn := range f.sockets {
		_ = websocket.Message.Send(conn, `{"event":"inbox"}`)
	}
}

func (f *fakeWorker) hangUp() {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, conn := range f.sockets {
		_ = conn.Close()
	}
}

func (f *fakeWorker) connect(s *Server) {
	conn := cloudflare.Connection{Name: "fusen", URL: f.url, Secret: "s3cret"}
	err := cloudflare.Save(s.cfg.CloudflareFile(), &conn)
	if err != nil {
		f.t.Fatal(err)
	}
}

func (f *fakeWorker) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	forgot := f.forgot
	if forgot {
		f.knocks++
	}
	midSync := func() {}
	if r.URL.Path == "/_owner/sync" && f.midSync != nil {
		midSync, f.midSync = f.midSync, nil
	}
	f.mu.Unlock()
	midSync()
	if forgot || r.Header.Get("Authorization") != "Bearer s3cret" {
		w.WriteHeader(http.StatusUnauthorized)
		return
	}
	if r.URL.Path == "/_owner/socket" {
		websocket.Server{Handler: f.listen}.ServeHTTP(w, r)
		return
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	pageID := strings.TrimPrefix(r.URL.Path, "/_owner/pages/")
	pageOfPhone, isPhone := strings.CutSuffix(pageID, "/phone")
	switch {
	case strings.Contains(pageID, "/blobs") && f.isOld:
		w.WriteHeader(http.StatusNotFound)
	case strings.Contains(pageID, "/blobs"):
		f.serveBlobs(w, r, pageID)
		return
	case isPhone && r.Method == http.MethodPut:
		var body map[string]string
		_ = json.NewDecoder(r.Body).Decode(&body)
		f.phones[pageOfPhone] = body["codeHash"]
	case isPhone:
		delete(f.phones, pageOfPhone)
	case r.Method == http.MethodPut:
		page := f.readPage(r)
		if !f.hasBlobs(pageID, page.meta["threads"], page.meta["places"]) {
			w.WriteHeader(http.StatusConflict)
			return
		}
		f.pages[pageID] = page
	case r.Method == http.MethodPatch:
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		f.expiry[pageID] = body["expiresAt"]
	case r.Method == http.MethodDelete:
		f.deleted = append(f.deleted, pageID)
		delete(f.pages, pageID)
	case r.URL.Path == "/_owner/sync" && f.failSyncs > 0:
		f.failSyncs--
		w.WriteHeader(http.StatusServiceUnavailable)
		return
	case r.URL.Path == "/_owner/sync":
		f.sync(w, r)
		return
	}
	_, _ = io.WriteString(w, "{}")
}

func (f *fakeWorker) readPage(r *http.Request) fakePage {
	err := r.ParseMultipartForm(1 << 20)
	if err != nil {
		f.t.Error(err)
	}
	var page fakePage
	_ = json.Unmarshal([]byte(r.FormValue("meta")), &page.meta)
	for name, into := range map[string]*string{"shell": &page.shell, "content": &page.content} {
		file, err := r.MultipartForm.File[name][0].Open()
		if err != nil {
			f.t.Fatal(err)
		}
		data, _ := io.ReadAll(file)
		*into = string(data)
	}
	return page
}

func (f *fakeWorker) sync(w http.ResponseWriter, r *http.Request) {
	var req cloudflare.SyncRequest
	_ = json.NewDecoder(r.Body).Decode(&req)
	if req.Instance != f.instance {
		req.Ack = 0
	}
	f.acks, f.limits, f.asked = append(f.acks, req.Ack), req.Limits, req
	answer := cloudflare.SyncResponse{Instance: f.instance, Entries: []cloudflare.Entry{}, Rev: req.Ack, Pages: []string{}}
	for pageID, threads := range req.Threads {
		if pageID == f.lacking || !f.hasBlobs(pageID, threads, req.Places[pageID]) {
			f.lacking, answer.Missing = "", append(answer.Missing, pageID)
			continue
		}
		f.pushed[pageID], f.places[pageID] = threads, req.Places[pageID]
	}
	maps.Copy(f.agents, req.Agents)
	for pageID := range f.pages {
		answer.Pages = append(answer.Pages, pageID)
	}
	for i, entry := range f.inbox {
		rev := int64(i + 1)
		if rev > req.Ack {
			answer.Entries, answer.Rev = append(answer.Entries, entry), rev
		}
	}
	err := json.NewEncoder(w).Encode(answer)
	if err != nil {
		f.t.Error(err)
	}
}

func (f *fakeWorker) serveBlobs(w http.ResponseWriter, r *http.Request, path string) {
	if f.failBlobs {
		w.WriteHeader(http.StatusServiceUnavailable)
		return
	}
	pageID, name, isOne := strings.Cut(path, "/blobs/")
	switch {
	case !isOne:
		there := map[string][]string{}
		for key := range f.blobs {
			rest, ofPage := strings.CutPrefix(key, strings.TrimSuffix(path, "/blobs")+"/")
			if ofPage {
				kind, id, _ := strings.Cut(rest, "/")
				there[kind] = append(there[kind], id)
			}
		}
		err := json.NewEncoder(w).Encode(there)
		if err != nil {
			f.t.Error(err)
		}
	case r.Method == http.MethodPut:
		data, _ := io.ReadAll(r.Body)
		_, id, _ := strings.Cut(name, "/")
		if blobID(data) != id {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		f.blobs[pageID+"/"+name] = data
	default:
		data, has := f.blobs[pageID+"/"+name]
		if !has {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		_, _ = w.Write(data)
	}
}

// hasBlobs reports whether every file these lists name is there. They are read as they came, whatever their Go type.
func (f *fakeWorker) hasBlobs(pageID string, threads, places any) bool {
	data, err := json.Marshal(map[string]any{"threads": threads, "places": places})
	if err != nil {
		f.t.Error(err)
	}
	var lists struct {
		Threads []store.Thread         `json:"threads"`
		Places  map[string]store.Place `json:"places"`
	}
	err = json.Unmarshal(data, &lists)
	if err != nil {
		f.t.Error(err)
	}
	for _, place := range lists.Places {
		if place.File == "" && f.blobs[pageID+"/readings/"+place.Reading] == nil {
			return false
		}
	}
	for _, thread := range lists.Threads {
		for _, message := range thread.Messages() {
			if message.Photo != nil && f.blobs[pageID+"/photos/"+message.Photo.ID] == nil {
				return false
			}
		}
	}
	return true
}

// keeps gives the Worker a file of a page, as a guest's browser would, and returns its id.
func (f *fakeWorker) keeps(pageID, kind string, data []byte) string {
	f.mu.Lock()
	defer f.mu.Unlock()
	id := blobID(data)
	f.blobs[pageID+"/"+kind+"/"+id] = data
	return id
}

func blobID(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func (f *fakeWorker) page(pageID string) fakePage {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.pages[pageID]
}

func (f *fakeWorker) seen(fn func()) {
	f.mu.Lock()
	defer f.mu.Unlock()
	fn()
}

func (f *fakeWorker) write(entries ...cloudflare.Entry) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.inbox = append(f.inbox, entries...)
}

func (f *fakeWorker) lastPushed(pageID string) []store.Thread {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.pushed[pageID]
}

func TestCloudflareNeedsConnectingFirst(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	id := h.open("plan.html", "<p>x</p>")
	cloud := targetNamed(t, h.preview(id).Targets, targetCloudflare)
	if cloud.Ready || !strings.Contains(cloud.Reason, "fusen connect cloudflare") || !cloud.Expires {
		t.Errorf("an unconnected Cloudflare: %+v", cloud)
	}
	status, out := h.publish(id, targetCloudflare)
	if status != http.StatusConflict {
		t.Errorf("publishing to an unconnected Cloudflare: %d %+v", status, out)
	}
}

func TestPublishingOnCloudflare(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	worker := newFakeWorker(t)
	worker.connect(h.server)
	id := h.open("plan.html", "<body><h1>Plan</h1></body>")
	h.do("POST", "/api/pages/"+id+"/comments", map[string]any{"body": "owner's private question", "ask": true, "private": true}, nil)

	status, out := h.publish(id, targetCloudflare)
	cloud := targetNamed(t, out.Targets, targetCloudflare)
	if status != http.StatusOK || cloud.State != stateLive || !strings.HasPrefix(cloud.Link, worker.url+"/s/") || len(cloud.QR) == 0 {
		t.Fatalf("publish: %d %+v", status, out)
	}
	if cloud.ExpiresAt == nil || time.Until(cloud.ExpiresAt.Time) < 6*24*time.Hour {
		t.Errorf("a new link should last 7 days by default: %+v", cloud.ExpiresAt)
	}
	token := strings.TrimSuffix(strings.TrimPrefix(cloud.Link, worker.url+"/s/"), "/")
	page := worker.page(id)
	if page.meta["token"] != token || page.meta["version"] != 1.0 || page.meta["title"] == "" {
		t.Errorf("meta: %+v", page.meta)
	}
	if !strings.Contains(page.shell, `data-fusen-role="guest"`) || !strings.Contains(page.shell, `data-fusen-api="/s/`+token+`/api"`) ||
		!strings.Contains(page.shell, `src="/s/`+token+`/content"`) || strings.Contains(page.shell, "allow-same-origin") {
		t.Errorf("shell:\n%s", page.shell)
	}
	if !strings.Contains(page.content, "<h1>Plan</h1>") || !strings.Contains(page.content, `data-fusen-shell="`+worker.url+`"`) {
		t.Errorf("content:\n%s", page.content)
	}
	policy, _ := page.meta["contentPolicy"].(string)
	if !strings.HasPrefix(policy, "sandbox allow-scripts") || !strings.HasSuffix(policy, "frame-ancestors "+worker.url) {
		t.Errorf("content policy: %q", policy)
	}
	threads, _ := page.meta["threads"].([]any)
	if len(threads) != 0 {
		t.Errorf("the owner's private question went to the Worker: %v", threads)
	}

	h.write("plan.html", "<body><h1>Plan, edited</h1></body>")
	_, again := h.publish(id)
	second := targetNamed(t, again.Targets, targetCloudflare)
	if second.Link != cloud.Link || !second.ExpiresAt.Equal(cloud.ExpiresAt.Time) || second.Version != 2 {
		t.Errorf("republish: %+v", second)
	}
	removed := h.browser("DELETE", "/api/pages/"+id, nil, nil)
	if removed != http.StatusConflict {
		t.Errorf("removed a page that is still on Cloudflare: %d", removed)
	}
	var changed targetView
	status = h.browser("PATCH", "/api/pages/"+id+"/publish/cloudflare", map[string]string{"expires": "never"}, &changed)
	worker.seen(func() {
		expiry, sent := worker.expiry[id]
		if status != http.StatusOK || changed.ExpiresAt != nil || !sent || expiry != nil {
			t.Errorf("change expiry: %d %+v", status, changed)
		}
	})
	status = h.browser("DELETE", "/api/pages/"+id+"/publish/cloudflare", nil, nil)
	worker.seen(func() {
		if status != http.StatusOK || len(worker.deleted) != 1 {
			t.Fatalf("take down: %d %v", status, worker.deleted)
		}
	})
	_, ok := h.server.store.CloudflareOf(id)
	if ok {
		t.Error("a page taken down is still recorded")
	}
}

func TestGuestCommentsComeDownFromCloudflare(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	worker := newFakeWorker(t)
	worker.connect(h.server)
	id := h.open("plan.html", "<p>Use Postgres</p>")
	var draft struct{ Comment store.Comment }
	h.do("POST", "/api/pages/"+id+"/comments", map[string]any{"body": "owner's private question", "ask": true, "private": true}, &draft)
	h.publish(id, targetCloudflare)

	ana := "aaaaaaaaaaaaaaaa"
	at := time.Now().UTC().Add(-time.Hour).Truncate(time.Millisecond)
	worker.write(
		cloudflare.Entry{ID: "c_0000000a", PageID: id, GuestID: ana, GuestName: "Ana\u202e", Body: " Why not SQLite? ", CreatedAt: at},
		cloudflare.Entry{ID: "c_0000000b", PageID: id, ParentID: "c_0000000a", GuestID: ana, GuestName: "Ana", Body: "Or both", CreatedAt: at.Add(48 * time.Hour)},
		cloudflare.Entry{ID: "not-an-id", PageID: id, GuestID: ana, Body: "bad id", CreatedAt: at},
		cloudflare.Entry{ID: "c_0000000c", PageID: id, ParentID: draft.Comment.ID, GuestID: ana, Body: "on a private draft", CreatedAt: at},
		cloudflare.Entry{ID: "c_0000000d", PageID: "p_elsewhere", GuestID: ana, Body: "another page", CreatedAt: at},
	)
	err := h.server.cloudSync.sync(context.Background(), true)
	if err != nil {
		t.Fatal(err)
	}
	root, ok := h.server.store.Comment("c_0000000a")
	if !ok || root.Author != store.AuthorGuest || root.Body != "Why not SQLite?" || root.GuestName != "Ana" || root.Status != store.CommentPosted {
		t.Fatalf("the guest's comment: %+v", root)
	}
	if !root.CreatedAt.Equal(at) {
		t.Errorf("a comment keeps the time it was written: got %v, want %v", root.CreatedAt, at)
	}
	reply, ok := h.server.store.Comment("c_0000000b")
	if !ok || string(reply.ParentID) != "c_0000000a" {
		t.Errorf("the guest's reply: %+v", reply)
	}
	if reply.CreatedAt.After(time.Now()) {
		t.Errorf("a comment can't come from the future: %v", reply.CreatedAt)
	}
	for _, skipped := range []string{"not-an-id", "c_0000000c", "c_0000000d"} {
		_, ok = h.server.store.Comment(skipped)
		if ok {
			t.Errorf("%s should have been skipped", skipped)
		}
	}

	err = h.server.cloudSync.sync(context.Background(), true)
	if err != nil {
		t.Fatal(err)
	}
	worker.seen(func() {
		acks := worker.acks
		if acks[len(acks)-1] != 5 {
			t.Errorf("acks = %v", acks)
		}
	})
	pushed := worker.lastPushed(id)
	if len(pushed) != 1 || pushed[0].ID != "c_0000000a" || len(pushed[0].Replies) != 1 {
		t.Errorf("threads sent up: %+v", pushed)
	}
	worker.seen(func() {
		if worker.limits != (config.Settings{}).PageLimits() {
			t.Errorf("limits sent up: %+v", worker.limits)
		}
	})

	worker.write(cloudflare.Entry{ID: "c_0000000b", PageID: id, ParentID: "c_0000000a", GuestID: ana, Body: "Or both, really", CreatedAt: at})
	_ = h.server.cloudSync.sync(context.Background(), true)
	reply, _ = h.server.store.Comment("c_0000000b")
	if reply.Body != "Or both" {
		t.Errorf("an edit from an older Worker changed a comment: %+v", reply)
	}
	h.do("POST", "/api/pages/"+id+"/comments", map[string]any{"body": "Compare them", "ask": true, "parentId": "c_0000000a"}, nil)
	worker.write(cloudflare.Entry{ID: "c_0000000a", PageID: id, GuestID: ana, Body: "gone", Deleted: true, CreatedAt: at})
	err = h.server.cloudSync.sync(context.Background(), true)
	if err != nil {
		t.Fatal(err)
	}
	root, ok = h.server.store.Comment("c_0000000a")
	if !ok || !root.Withdrawn || root.Body != "" || root.GuestName != "Ana" {
		t.Errorf("a guest deleting a message with replies under it leaves a placeholder: %+v", root)
	}
}

func TestAPlaceholderFromCloudflareComesInWithNoWords(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	worker := newFakeWorker(t)
	worker.connect(h.server)
	id := h.open("plan.html", "<p>x</p>")
	h.publish(id, targetCloudflare)
	ana, ben := "aaaaaaaaaaaaaaaa", "bbbbbbbbbbbbbbbb"
	at := time.Now().UTC().Add(-time.Hour).Truncate(time.Millisecond)

	worker.write(
		cloudflare.Entry{ID: "c_0000000a", PageID: id, Author: "guest", GuestID: ana, GuestName: "Ana", Withdrawn: true, CreatedAt: at},
		cloudflare.Entry{ID: "c_0000000b", PageID: id, Author: "guest", ParentID: "c_0000000a", GuestID: ben, GuestName: "Ben", Body: "still here", CreatedAt: at.Add(time.Minute)},
		cloudflare.Entry{ID: "c_0000000c", PageID: id, Author: "guest", GuestID: ana, Body: " ", CreatedAt: at},
		cloudflare.Entry{ID: "c_0000000d", PageID: id, Author: "user", GuestID: ana, Withdrawn: true, CreatedAt: at},
	)
	err := h.server.cloudSync.sync(context.Background(), true)
	if err != nil {
		t.Fatal(err)
	}
	root, ok := h.server.store.Comment("c_0000000a")
	if !ok || !root.Withdrawn || root.Body != "" || root.Author != store.AuthorGuest || root.GuestName != "Ana" {
		t.Fatalf("the placeholder: %+v", root)
	}
	reply, ok := h.server.store.Comment("c_0000000b")
	if !ok || string(reply.ParentID) != "c_0000000a" {
		t.Fatalf("the reply under it: %+v", reply)
	}
	for _, refused := range []string{"c_0000000c", "c_0000000d"} {
		_, ok = h.server.store.Comment(refused)
		if ok {
			t.Errorf("%s has no words and is not a placeholder, so it should not come in", refused)
		}
	}
}

func TestAWorkerDeployedAfreshStartsOver(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	worker := newFakeWorker(t)
	worker.connect(h.server)
	id := h.open("plan.html", "<p>Use Postgres</p>")
	h.publish(id, targetCloudflare)
	ana := "aaaaaaaaaaaaaaaa"
	worker.write(
		cloudflare.Entry{ID: "c_0000000a", PageID: id, GuestID: ana, Body: "one", CreatedAt: time.Now()},
		cloudflare.Entry{ID: "c_0000000b", PageID: id, GuestID: ana, Body: "two", CreatedAt: time.Now()},
	)
	for range 2 {
		err := h.server.cloudSync.sync(context.Background(), true)
		if err != nil {
			t.Fatal(err)
		}
	}

	worker.redeploy()
	h.publish(id, targetCloudflare)
	worker.write(cloudflare.Entry{ID: "c_0000000c", PageID: id, GuestID: ana, Body: "on the new Worker", CreatedAt: time.Now()})
	err := h.server.cloudSync.sync(context.Background(), true)
	if err != nil {
		t.Fatal(err)
	}
	_, ok := h.server.store.Comment("c_0000000c")
	if !ok {
		t.Error("a comment on the new Worker was taken for one already acknowledged")
	}
	err = h.server.cloudSync.sync(context.Background(), true)
	if err != nil {
		t.Fatal(err)
	}
	pushed := worker.lastPushed(id)
	if len(pushed) != 3 {
		t.Errorf("the new Worker should get every thread: %+v", pushed)
	}
}

func TestALinkOnAnotherWorkerIsLeftAlone(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	first := newFakeWorker(t)
	first.connect(h.server)
	id := h.open("plan.html", "<p>x</p>")
	h.publish(id, targetCloudflare)

	var onWorker struct{ Links []cloudflare.PageLink }
	h.browser("GET", "/api/cloudflare/links", nil, &onWorker)
	if len(onWorker.Links) != 1 || onWorker.Links[0].PageID != id {
		t.Fatalf("the links that work on the connected Worker: %+v", onWorker.Links)
	}

	second := newFakeWorker(t)
	second.connect(h.server)
	err := h.server.cloudSync.sync(context.Background(), true)
	if err != nil {
		t.Fatal(err)
	}
	h.browser("GET", "/api/cloudflare/links", nil, &onWorker)
	if len(onWorker.Links) != 0 {
		t.Errorf("a link on another Worker isn't one on this one: %+v", onWorker.Links)
	}
	second.seen(func() {
		if len(second.acks) != 0 {
			t.Errorf("fusen synced a page that isn't on this Worker: %v", second.acks)
		}
	})
	cloud := targetNamed(t, h.preview(id).Targets, targetCloudflare)
	if cloud.State != stateLive || !cloud.CutOff || len(cloud.Warnings) != 1 ||
		cloud.Warnings[0].Help != helpCloudflare || !strings.Contains(cloud.Warnings[0].Text, "another Worker") {
		t.Errorf("a link on another Worker: %+v", cloud)
	}
	var refused struct{ Error string }
	status := h.browser("DELETE", "/api/pages/"+id+"/publish/cloudflare", nil, &refused)
	if status != http.StatusConflict || !strings.Contains(refused.Error, "another Worker") {
		t.Errorf("turning off a link on another Worker: %d %q", status, refused.Error)
	}
	first.seen(func() {
		if len(first.deleted)+len(second.deleted) != 0 {
			t.Errorf("a Worker was asked to delete: %v %v", first.deleted, second.deleted)
		}
	})

	_, out := h.publish(id, targetCloudflare)
	cloud = targetNamed(t, out.Targets, targetCloudflare)
	if !strings.HasPrefix(cloud.Link, second.url+"/s/") || len(cloud.Warnings) != 0 {
		t.Errorf("publishing should put the page on the Worker fusen is connected to: %+v", cloud)
	}
}

func TestThePhoneHearsHowTheAgentIsOnTheLaptop(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	worker := newFakeWorker(t)
	worker.connect(h.server)
	var opened struct {
		Page store.Page `json:"page"`
	}
	file := h.write("plan.html", "<p>x</p>")
	h.do("POST", "/api/pages", map[string]string{"file": file, "cwd": h.project, "session": "s1"}, &opened)
	id := opened.Page.ID
	h.publish(id, targetCloudflare)
	told := func() cloudflare.Agent {
		t.Helper()
		err := h.server.cloudSync.sync(context.Background(), true)
		if err != nil {
			t.Fatal(err)
		}
		var agent cloudflare.Agent
		worker.seen(func() { agent = worker.agents[id] })
		return agent
	}
	before := told()
	if before.State != sessions.Offline {
		t.Errorf("with no agent session, the Worker heard %+v", before)
	}
	_, isListening := h.server.sessions.Listen(sessions.Process{Session: "s1", Agent: "claude"})
	if !isListening {
		t.Fatal("nobody else listens, and still the session was taken")
	}
	after := told()
	if after != (cloudflare.Agent{State: sessions.Listening, Label: "Claude Code"}) {
		t.Errorf("once the session listens, the Worker heard %+v", after)
	}
}

func TestAPlaceThatFailsMissesTheVersionUntilTheNextPublish(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	worker := newFakeWorker(t)
	worker.connect(h.server)
	id := h.open("plan.html", "<h1>v1</h1>")
	h.publish(id, targetCloudflare)
	h.publish(id, targetGist)
	h.write("plan.html", "<h1>v2</h1>")
	h.gist.fail = errors.New("GitHub is down")
	otherTab := openTab(t, h.http.Client(), h.http.URL+"/api/pages/"+id+"/socket")

	status, half := h.publish(id)
	if status != http.StatusOK || half.Version.Number != 2 {
		t.Fatalf("publishing while GitHub is down: %d %+v", status, half)
	}
	if len(half.Missed) != 1 || half.Missed[0] != (missedPlace{Name: targetGist, Reason: "GitHub is down"}) {
		t.Errorf("the places that missed version 2: %+v", half.Missed)
	}
	if !strings.Contains(worker.page(id).content, "v2") {
		t.Error("Cloudflare didn't get version 2")
	}
	for heard := ""; heard != eventSharing; {
		// What the publish wrote is news of its own, before or after this.
		heard = otherTab.next().Event
	}
	versions := func(views []targetView) [2]int {
		return [2]int{targetNamed(t, views, targetCloudflare).Version, targetNamed(t, views, targetGist).Version}
	}
	if versions(half.Targets) != [2]int{2, 1} {
		t.Errorf("Cloudflare and the gist show versions %v, want 2 and 1", versions(half.Targets))
	}
	sent, _ := h.server.store.CloudflareOf(id)

	status, still := h.publish(id)
	if status != http.StatusBadGateway || !strings.Contains(still.Error, "GitHub is down") {
		t.Errorf("publishing again while GitHub is still down: %d %+v", status, still)
	}
	h.gist.fail = nil
	status, whole := h.publish(id)
	if status != http.StatusOK || whole.Version.Number != 2 || len(whole.Missed) != 0 || versions(whole.Targets) != [2]int{2, 2} {
		t.Errorf("publishing again with GitHub back: %d %+v", status, whole)
	}
	if len(h.gist.requests) != 2 || !strings.Contains(string(h.gist.requests[1].HTML), "v2") {
		t.Errorf("the gist didn't catch up: %+v", h.gist.requests)
	}
	record, _ := h.server.store.CloudflareOf(id)
	if record.UpdatedAt != sent.UpdatedAt {
		t.Error("Cloudflare was sent the version it already had")
	}
}

func TestADisconnectedPlaceDoesntHoldThePublish(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	worker := newFakeWorker(t)
	worker.connect(h.server)
	id := h.open("plan.html", "<p>x</p>")
	h.publish(id, targetCloudflare)
	err := cloudflare.Forget(h.server.cfg.CloudflareFile())
	if err != nil {
		t.Fatal(err)
	}
	h.write("plan.html", "<p>y</p>")

	cloud := targetNamed(t, h.preview(id).Targets, targetCloudflare)
	if cloud.State != stateLive || !cloud.CutOff || len(cloud.Warnings) != 1 || cloud.Warnings[0] != lostWorker {
		t.Errorf("a link whose Worker fusen is no longer connected to: %+v", cloud)
	}
	h.publish(id, targetWifi)
	status, out := h.publish(id)
	if status != http.StatusOK || out.Version.Number != 2 || len(out.Missed) != 1 || out.Missed[0].Name != targetCloudflare {
		t.Fatalf("publishing past a disconnected Cloudflare: %d %+v", status, out)
	}
	if !strings.Contains(out.Missed[0].Reason, "fusen connect cloudflare") {
		t.Errorf("why Cloudflare missed it: %q", out.Missed[0].Reason)
	}
	var refused struct{ Error string }
	status = h.browser("DELETE", "/api/pages/"+id+"/publish/cloudflare", nil, &refused)
	if status != http.StatusConflict || !strings.Contains(refused.Error, "still works") {
		t.Fatalf("turning off a link on a disconnected Worker: %d %q", status, refused.Error)
	}
	_, ok := h.server.store.CloudflareOf(id)
	if !ok {
		t.Fatal("fusen forgot a link that still works")
	}
	worker.connect(h.server)
	status = h.browser("DELETE", "/api/pages/"+id+"/publish/cloudflare", nil, nil)
	if status != http.StatusOK {
		t.Fatalf("turning the link off once connected again: %d", status)
	}
	status, out = h.publish(id)
	if status != http.StatusOK || out.Version.Number != 2 || len(out.Missed) != 0 {
		t.Errorf("publishing after turning the link off: %d %+v", status, out)
	}
}

func TestAnExpiredPageIsAskedForItsWaitingCommentsForThirtyDays(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	worker := newFakeWorker(t)
	worker.connect(h.server)
	id := h.open("plan.html", "<p>x</p>")
	h.publish(id, targetCloudflare)
	record, _ := h.server.store.CloudflareOf(id)
	syncAfter := func(sinceExpiry time.Duration, commentID string) bool {
		t.Helper()
		record.ExpiresAt = &store.Time{Time: time.Now().Add(-sinceExpiry)}
		err := h.server.store.SetCloudflare(record)
		if err != nil {
			t.Fatal(err)
		}
		worker.write(entryFor(id, commentID))
		// As if it had told that someone was here and nothing of the agent, so there is news of both.
		h.server.cloudSync.mu.Lock()
		delete(h.server.cloudSync.toldAgents, id)
		h.server.cloudSync.toldPeople[id] = []people.Person{people.Owner(people.AtLaptop)}
		h.server.cloudSync.mu.Unlock()
		err = h.server.cloudSync.sync(context.Background(), true)
		if err != nil {
			t.Fatal(err)
		}
		_, isTaken := h.server.store.Comment(commentID)
		return isTaken
	}

	if !syncAfter(30*24*time.Hour-time.Minute, "c_0000000a") {
		t.Error("a comment left before the link ended was not taken within 30 days")
	}
	worker.seen(func() {
		asked := worker.asked
		if len(asked.Threads) != 0 || len(asked.People) != 0 || len(asked.Agents) != 0 {
			t.Errorf("sent for an ended page: lists %v, people %v, agents %v", asked.Threads, asked.People, asked.Agents)
		}
	})
	if syncAfter(30*24*time.Hour, "c_0000000b") {
		t.Error("the Worker was still asked for the page after 30 days")
	}
}

func TestAnExpiredCloudflareLinkCantBeExtended(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	worker := newFakeWorker(t)
	worker.connect(h.server)
	id := h.open("plan.html", "<p>x</p>")
	h.publish(id, targetCloudflare)
	record, _ := h.server.store.CloudflareOf(id)
	record.ExpiresAt = &store.Time{Time: time.Now().Add(-time.Minute)}
	err := h.server.store.SetCloudflare(record)
	if err != nil {
		t.Fatal(err)
	}

	var refused struct{ Error string }
	status := h.browser("PATCH", "/api/pages/"+id+"/publish/cloudflare", map[string]string{"expires": "7d"}, &refused)
	if status != http.StatusConflict || !strings.Contains(refused.Error, "turn Cloudflare on again") {
		t.Errorf("extending an expired link: %d %q", status, refused.Error)
	}
	expired := targetNamed(t, h.preview(id).Targets, targetCloudflare)
	if expired.State != stateOff || len(expired.Warnings) != 0 {
		t.Errorf("an expired link should read as off, like an expired wifi link: %+v", expired)
	}
	worker.seen(func() {
		if len(worker.expiry) != 0 {
			t.Errorf("the Worker was asked to extend a page it no longer has: %v", worker.expiry)
		}
	})
	_, out := h.publish(id, targetCloudflare)
	cloud := targetNamed(t, out.Targets, targetCloudflare)
	if cloud.State != stateLive || cloud.Link != record.Link {
		t.Errorf("publishing again should turn the same link back on: %+v", cloud)
	}
}

func TestTheWorkerSaysWhenGuestsWrote(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	worker := newFakeWorker(t)
	worker.connect(h.server)
	id := h.open("plan.html", "<p>Use Postgres</p>")
	h.publish(id, targetCloudflare)
	eventually(t, "fusen connects to the Worker", func() bool { return worker.listeners() == 1 })

	worker.write(cloudflare.Entry{ID: "c_0000000a", PageID: id, GuestID: "aaaaaaaaaaaaaaaa", Body: "Why not SQLite?", CreatedAt: time.Now()})
	worker.tellInbox()
	eventually(t, "the guest's comment comes down", func() bool {
		_, ok := h.server.store.Comment("c_0000000a")
		return ok
	})
}

func TestAPageMissingFromTheWorkerShowsSo(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	worker := newFakeWorker(t)
	worker.connect(h.server)
	id := h.open("plan.html", "<p>x</p>")
	h.publish(id, targetCloudflare)
	owner := openTab(t, h.http.Client(), h.http.URL+"/api/pages/"+id+"/socket")
	worker.seen(func() { delete(worker.pages, id) })
	err := h.server.cloudSync.sync(context.Background(), true)
	if err != nil {
		t.Fatal(err)
	}
	owner.hears(eventSharing)
	cloud := targetNamed(t, h.preview(id).Targets, targetCloudflare)
	if cloud.State != statePaused || len(cloud.Warnings) != 1 || cloud.Warnings[0].Help != helpCloudflare ||
		!strings.Contains(cloud.Warnings[0].Text, "no longer has this page") {
		t.Fatalf("a page the Worker lost: %+v", cloud)
	}
	_, out := h.publish(id, targetCloudflare)
	cloud = targetNamed(t, out.Targets, targetCloudflare)
	if cloud.State != stateLive {
		t.Errorf("publishing again should put it back: %+v", cloud)
	}
}

func TestTheWatchFollowsTheConnectedWorker(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	first := newFakeWorker(t)
	first.connect(h.server)
	id := h.open("plan.html", "<p>x</p>")
	h.publish(id, targetCloudflare)
	eventually(t, "fusen listens to the first Worker", func() bool { return first.listeners() == 1 })

	second := newFakeWorker(t)
	second.connect(h.server)
	h.publish(id, targetCloudflare)
	eventually(t, "fusen lets go of the old Worker", func() bool { return first.listeners() == 0 })
	eventually(t, "fusen listens to the new Worker", func() bool { return second.listeners() == 1 })
}

func TestAFailedSyncIsTriedAgain(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	worker := newFakeWorker(t)
	worker.connect(h.server)
	id := h.open("plan.html", "<p>x</p>")
	h.publish(id, targetCloudflare)
	eventually(t, "fusen listens to the Worker", func() bool { return worker.listeners() == 1 })

	worker.seen(func() { worker.failSyncs = 1 })
	worker.write(cloudflare.Entry{ID: "c_0000000a", PageID: id, GuestID: "aaaaaaaaaaaaaaaa", Body: "hi", CreatedAt: time.Now()})
	worker.tellInbox()
	eventually(t, "the comment comes down after a failed round", func() bool {
		_, ok := h.server.store.Comment("c_0000000a")
		return ok
	})
}

func TestACommentWrittenDuringASyncGoesUpToo(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	worker := newFakeWorker(t)
	worker.connect(h.server)
	id := h.open("plan.html", "<p>x</p>")
	h.publish(id, targetCloudflare)
	eventually(t, "fusen listens to the Worker", func() bool { return worker.listeners() == 1 })
	comment := func(body string) { h.do("POST", "/api/pages/"+id+"/comments", map[string]any{"body": body}, nil) }

	worker.seen(func() { worker.midSync = func() { comment("written while the first goes up") } })
	comment("first")

	eventually(t, "both comments are on the Worker", func() bool { return len(worker.lastPushed(id)) == 2 })
}

func TestAChangeElsewhereCostsNoRequest(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	worker := newFakeWorker(t)
	worker.connect(h.server)
	id := h.open("plan.html", "<p>x</p>")
	h.publish(id, targetCloudflare)
	ctx := context.Background()
	rounds := func() (n int) {
		worker.seen(func() { n = len(worker.acks) })
		return n
	}
	eventually(t, "fusen connects and catches up", func() bool { return worker.listeners() == 1 && rounds() >= 1 })
	eventually(t, "the publish's own change is sent", func() bool { return worker.lastPushed(id) != nil })
	before := rounds()

	other := h.open("notes.html", "<p>y</p>")
	h.do("POST", "/api/pages/"+other+"/comments", map[string]any{"body": "a note on a page nobody sees"}, nil)
	err := h.server.cloudSync.sync(ctx, false)
	if err != nil || rounds() != before {
		t.Errorf("a change elsewhere: %d rounds, want %d (%v)", rounds(), before, err)
	}
	err = h.server.cloudSync.sync(ctx, true)
	if err != nil || rounds() != before+1 {
		t.Errorf("the Worker asking: %d rounds, want %d (%v)", rounds(), before+1, err)
	}
}

func TestALostWorkerIsNotTriedAgain(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	worker := newFakeWorker(t)
	worker.connect(h.server)
	id := h.open("plan.html", "<p>x</p>")
	h.publish(id, targetCloudflare)
	eventually(t, "fusen listens to the Worker", func() bool { return worker.listeners() == 1 })

	worker.seen(func() { worker.forgot = true })
	worker.hangUp()
	knocks := func() (n int) {
		worker.seen(func() { n = worker.knocks })
		return n
	}
	eventually(t, "fusen finds the Worker lost", func() bool {
		cloud := targetNamed(t, h.preview(id).Targets, targetCloudflare)
		return cloud.CutOff && len(cloud.Warnings) == 1 && cloud.Warnings[0] == lostWorker
	})
	before := knocks()
	time.Sleep(3 * retryAfter)
	after := knocks()
	if after != before {
		t.Errorf("fusen kept knocking on a lost Worker: %d more times", after-before)
	}

	worker.seen(func() { worker.forgot = false })
	h.publish(id, targetCloudflare)
	eventually(t, "fusen listens again", func() bool { return worker.listeners() == 1 })
}

func eventually(t *testing.T, what string, check func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for !check() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting: %s", what)
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func TestTheOwnersPhoneLink(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	worker := newFakeWorker(t)
	worker.connect(h.server)
	id := h.open("plan.html", "<p>Use Postgres</p>")
	var draft struct{ Comment store.Comment }
	h.do("POST", "/api/pages/"+id+"/comments", map[string]any{"body": "owner's private question", "ask": true, "private": true}, &draft)
	h.publish(id, targetCloudflare)
	phone := "bbbbbbbbbbbbbbbb"
	at := time.Now().UTC().Add(-time.Minute)
	ownerEntry := cloudflare.Entry{ID: "c_0000000e", PageID: id, Author: "user", GuestID: phone, Body: "from my phone", CreatedAt: at}

	worker.write(ownerEntry)
	err := h.server.cloudSync.sync(context.Background(), true)
	if err != nil {
		t.Fatal(err)
	}
	_, ok := h.server.store.Comment(ownerEntry.ID)
	if ok {
		t.Fatal("an owner's comment came in with no phone link on")
	}
	worker.write(
		cloudflare.Entry{ID: "c_00000011", PageID: id, GuestID: "aaaaaaaaaaaaaaaa", Body: "a guest's thought", CreatedAt: at},
		cloudflare.Entry{ID: "x_0000000a", PageID: id, Kind: "delete", Target: "c_00000011", GuestID: phone},
	)
	err = h.server.cloudSync.sync(context.Background(), true)
	if err != nil {
		t.Fatal(err)
	}
	_, ok = h.server.store.Comment("c_00000011")
	if !ok {
		t.Fatal("a delete came in with no phone link on")
	}

	var on struct {
		Phone string   `json:"phone"`
		QR    []string `json:"qr"`
	}
	status := h.browser("POST", "/api/pages/"+id+"/phone", nil, &on)
	if status != http.StatusOK || len(on.QR) == 0 {
		t.Fatalf("phone link: %d %+v", status, on)
	}
	link, code, _ := strings.Cut(on.Phone, "?phone=")
	cloud, _ := h.server.store.CloudflareOf(id)
	sum := sha256.Sum256([]byte(code))
	worker.seen(func() {
		if link != cloud.Link || worker.phones[id] != hex.EncodeToString(sum[:]) {
			t.Errorf("the Worker should have the code's hash: %q %v", on.Phone, worker.phones)
		}
	})
	err = h.server.cloudSync.sync(context.Background(), true)
	if err != nil {
		t.Fatal(err)
	}
	pushed := worker.lastPushed(id)
	if len(pushed) != 2 || pushed[1].ID != draft.Comment.ID {
		t.Errorf("the phone should get the owner's private threads: %+v", pushed)
	}

	answer, err := h.server.store.AddComment(id, store.NewComment{Body: "here", ParentID: draft.Comment.ID, Author: store.AuthorAgent})
	if err != nil {
		t.Fatal(err)
	}
	worker.write(
		cloudflare.Entry{ID: "c_0000000f", PageID: id, Author: "user", GuestID: phone, Body: "from my phone", CreatedAt: at, Ask: true, Private: true},
		cloudflare.Entry{ID: "c_00000010", PageID: id, Author: "user", GuestID: phone, Body: "a note", CreatedAt: at, Private: true},
		cloudflare.Entry{ID: "x_00000001", PageID: id, Kind: "public", Target: answer.ID, GuestID: phone},
		cloudflare.Entry{ID: "x_00000002", PageID: id, Kind: "resolve", Target: draft.Comment.ID, GuestID: phone},
	)
	err = h.server.cloudSync.sync(context.Background(), true)
	if err != nil {
		t.Fatal(err)
	}
	mine, ok := h.server.store.Comment("c_0000000f")
	if !ok || mine.Author != store.AuthorUser || mine.Status != store.CommentSent || !mine.Private {
		t.Errorf("the phone's private question: %+v", mine)
	}
	plain, ok := h.server.store.Comment("c_00000010")
	if !ok || plain.IsAsk() || plain.Private {
		t.Errorf("a phone note can't be private without asking: %+v", plain)
	}
	note, _ := h.server.store.Comment(draft.Comment.ID)
	if note.Status != store.CommentResolved || note.Private {
		t.Errorf("the thread made public and resolved on the phone: %+v", note)
	}
	worker.write(cloudflare.Entry{ID: "x_00000003", PageID: id, Kind: "reopen", Target: answer.ID, GuestID: phone})
	err = h.server.cloudSync.sync(context.Background(), true)
	if err != nil {
		t.Fatal(err)
	}
	note, _ = h.server.store.Comment(draft.Comment.ID)
	if note.Status == store.CommentResolved {
		t.Errorf("the thread reopened on the phone: %+v", note)
	}
	worker.write(
		cloudflare.Entry{ID: "x_00000004", PageID: id, Kind: "delete", Target: "c_00000011", GuestID: phone},
		cloudflare.Entry{ID: "x_00000005", PageID: id, Kind: "delete", Target: draft.Comment.ID, GuestID: phone},
	)
	err = h.server.cloudSync.sync(context.Background(), true)
	if err != nil {
		t.Fatal(err)
	}
	_, ok = h.server.store.Comment("c_00000011")
	if ok {
		t.Error("the phone couldn't delete a guest's comment")
	}
	_, ok = h.server.store.Comment(draft.Comment.ID)
	if ok {
		t.Error("the phone couldn't delete a thread the agent was asked about")
	}

	status = h.browser("DELETE", "/api/pages/"+id+"/phone", nil, nil)
	if status != http.StatusOK {
		t.Fatalf("turning the phone link off: %d", status)
	}
	worker.seen(func() {
		_, ok := worker.phones[id]
		if ok {
			t.Error("the Worker still has the phone link")
		}
	})
	record, _ := h.server.store.CloudflareOf(id)
	if record.Phone != "" {
		t.Errorf("fusen still has the phone link: %+v", record)
	}
}

func TestThePhoneLinkWaitsForAPublish(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	worker := newFakeWorker(t)
	worker.connect(h.server)
	id := h.open("plan.html", "<p>x</p>")
	h.publish(id, targetCloudflare)

	unlock := h.server.publishing.lock(id)
	done := make(chan int)
	go func() { done <- h.browser("POST", "/api/pages/"+id+"/phone", nil, nil) }()
	select {
	case status := <-done:
		t.Fatalf("the phone link was made during a publish: %d", status)
	case <-time.After(100 * time.Millisecond):
	}
	unlock()
	status := <-done
	if status != http.StatusOK {
		t.Fatalf("phone link after the publish: %d", status)
	}
}

func TestAPhoneActionNeedsAThreadOnItsPage(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	id := h.open("plan.html", "<p>x</p>")
	other := h.open("other.html", "<p>y</p>")
	var elsewhere struct{ Comment store.Comment }
	h.do("POST", "/api/pages/"+other+"/comments", map[string]any{"body": "elsewhere"}, &elsewhere)
	for _, kind := range []string{"resolve", "reopen", "public", "delete", "send"} {
		err := h.server.takePhoneAction(&cloudflare.Entry{PageID: id, Kind: kind, Target: elsewhere.Comment.ID})
		if !errors.Is(err, errBadEntry) {
			t.Errorf("%s on another page's thread: err = %v", kind, err)
		}
	}
}
