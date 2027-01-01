package server

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/souvikinator/fusen/internal/config"
	"github.com/souvikinator/fusen/internal/gist"
	"github.com/souvikinator/fusen/internal/handoff"
	"github.com/souvikinator/fusen/internal/login"
	"github.com/souvikinator/fusen/internal/store"
	"github.com/souvikinator/fusen/internal/token"
)

type fakeGist struct {
	mu       sync.Mutex
	requests []gist.Request
	deleted  []string
	fail     error
	// remade is the id of the gist made when the page's own is gone from GitHub.
	remade string
}

func (*fakeGist) Account(context.Context) (string, error) { return "octo", nil }

func (f *fakeGist) Publish(_ context.Context, req *gist.Request) (gist.Published, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.fail != nil {
		return gist.Published{}, f.fail
	}
	f.requests = append(f.requests, *req)
	return gist.Published{ID: cmp.Or(f.remade, "abc123")}, nil
}

func (f *fakeGist) Delete(_ context.Context, id string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.deleted = append(f.deleted, id)
	return nil
}

// heldPort opens a free port and keeps it open until the guest server takes it, so a test running in
// parallel can't grab the port in between. Later opens, after the server let go of it, listen afresh.
func heldPort(t *testing.T) (port int, listen func(context.Context, string) (net.Listener, error)) {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr, ok := listener.Addr().(*net.TCPAddr)
	if !ok {
		t.Fatal("not a TCP address")
	}
	held := make(chan net.Listener, 1)
	held <- listener
	t.Cleanup(func() {
		select {
		case unused := <-held:
			err := unused.Close()
			if err != nil {
				t.Error(err)
			}
		default:
		}
	})
	return addr.Port, func(ctx context.Context, address string) (net.Listener, error) {
		select {
		case first := <-held:
			return first, nil
		default:
			return (&net.ListenConfig{}).Listen(ctx, "tcp", address)
		}
	}
}

type sharingHarness struct {
	*harness

	gist *fakeGist
}

func newSharingHarness(t *testing.T) *sharingHarness {
	t.Helper()
	return newHarnessWithEnv(t, func(name string) string {
		if name == "GITHUB_TOKEN" {
			return "ghp_test"
		}
		return ""
	})
}

func newHarnessWithEnv(t *testing.T, getenv func(string) string) *sharingHarness {
	t.Helper()
	fake := &fakeGist{}
	guestPort, listenGuests := heldPort(t)
	cfg := config.Config{Port: 4747, GuestPort: guestPort, ContentPort: 4749, Home: t.TempDir()}
	logins := login.New(cfg, nil, getenv)
	s, err := New(Options{Config: cfg, Version: "test", Gist: fake, Logins: logins, Logger: quietLogger()})
	if err != nil {
		t.Fatal(err)
	}
	s.guests.address = func() (net.IP, error) { return net.IPv4(127, 0, 0, 1), nil }
	s.guests.listen = listenGuests
	h := startHarness(t, s, t.TempDir())
	t.Cleanup(func() { s.guests.close(context.Background()) })
	return &sharingHarness{harness: h, gist: fake}
}

type published struct {
	Version store.Version `json:"version"`
	Inlined []string      `json:"inlined"`
	Skipped []string      `json:"skipped"`
	Missed  []missedPlace `json:"missed"`
	Targets []targetView  `json:"targets"`
	Error   string        `json:"error"`
	Code    string        `json:"code"`
}

func targetNamed(t *testing.T, views []targetView, name string) targetView {
	t.Helper()
	for _, view := range views {
		if view.Name == name {
			return view
		}
	}
	t.Fatalf("no %s in %+v", name, views)
	return targetView{}
}

func (p *published) link() string {
	for _, view := range p.Targets {
		if view.Name == targetWifi {
			return view.Link
		}
	}
	return ""
}

type previewBody struct {
	Checksum string       `json:"checksum"`
	Secrets  []string     `json:"secrets"`
	Targets  []targetView `json:"targets"`
	Version  int          `json:"version"`
	Error    string       `json:"error"`
}

// preview is what publishing to the places would send; no places means an update.
func (h *sharingHarness) preview(pageID string, to ...string) previewBody {
	h.t.Helper()
	var out previewBody
	status := h.browser("POST", "/api/pages/"+pageID+"/publish/preview", map[string]any{"to": append([]string{}, to...)}, &out)
	if status != http.StatusOK {
		h.t.Fatalf("preview: %d %s", status, out.Error)
	}
	return out
}

func (h *sharingHarness) sharing(pageID string) sharingView {
	h.t.Helper()
	var out sharingView
	status := h.browser("GET", "/api/pages/"+pageID+"/sharing", nil, &out)
	if status != http.StatusOK {
		h.t.Fatalf("sharing: %d", status)
	}
	return out
}

func (h *sharingHarness) publish(pageID string, to ...string) (int, published) {
	h.t.Helper()
	request := map[string]any{"checksum": h.preview(pageID, to...).Checksum, "to": append([]string{}, to...)}
	var out published
	status := h.browser("POST", "/api/pages/"+pageID+"/publish", request, &out)
	return status, out
}

type guest struct {
	t      *testing.T
	client *http.Client
	link   string
}

func newGuest(t *testing.T, link string) *guest {
	t.Helper()
	jar, err := cookiejar.New(nil)
	if err != nil {
		t.Fatal(err)
	}
	return &guest{t: t, client: &http.Client{Jar: jar}, link: link}
}

func (g *guest) request(method, path string, body any) (status int, data []byte) {
	g.t.Helper()
	var reader io.Reader = http.NoBody
	if body != nil {
		payload, err := json.Marshal(body)
		if err != nil {
			g.t.Fatal(err)
		}
		reader = bytes.NewReader(payload)
	}
	req, err := http.NewRequestWithContext(context.Background(), method, g.link+path, reader)
	if err != nil {
		g.t.Fatal(err)
	}
	req.Header.Set("X-Fusen", "1")
	resp, err := g.client.Do(req)
	if err != nil {
		g.t.Fatal(err)
	}
	defer resp.Body.Close()
	data, err = io.ReadAll(resp.Body)
	if err != nil {
		g.t.Fatal(err)
	}
	return resp.StatusCode, data
}

type guestViewBody struct {
	Threads []guestThread `json:"threads"`
	Version struct {
		Number int `json:"number"`
	} `json:"version"`
}

func (g *guest) view() guestViewBody {
	g.t.Helper()
	status, data := g.request("GET", "api", nil)
	if status != http.StatusOK {
		g.t.Fatalf("guest view: %d %s", status, data)
	}
	var view guestViewBody
	err := json.Unmarshal(data, &view)
	if err != nil {
		g.t.Fatal(err)
	}
	return view
}

func TestWifiShareShowsTheFrozenPageToGuests(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	h.write("chart.png", "PNG")
	id := h.open("plan.html", `<body><h1>Plan v1</h1><img src="chart.png"></body>`)

	status, out := h.publish(id, targetWifi)
	if status != http.StatusOK || out.Version.Number != 1 || !strings.HasPrefix(out.link(), "http://127.0.0.1:") {
		t.Fatalf("publish: %d %+v", status, out)
	}
	if len(out.Inlined) != 1 || out.Inlined[0] != "chart.png" {
		t.Errorf("inlined = %v", out.Inlined)
	}
	wifi := targetNamed(t, out.Targets, targetWifi)
	if wifi.ExpiresAt == nil || time.Until(wifi.ExpiresAt.Time) < 6*24*time.Hour {
		t.Errorf("a new link should last 7 days by default: %+v", wifi)
	}

	visitor := newGuest(t, out.link())
	status, shell := visitor.request("GET", "", nil)
	if status != http.StatusOK || !strings.Contains(string(shell), `data-fusen-role="guest"`) || strings.Contains(string(shell), "Plan v1") {
		t.Fatalf("guest shell: %d %s", status, shell)
	}
	if !strings.Contains(string(shell), `src="/s/`) || !strings.Contains(string(shell), `sandbox="allow-scripts`) || strings.Contains(string(shell), "allow-same-origin") {
		t.Errorf("the shared copy must be framed sandboxed, with no origin:\n%s", shell)
	}
	status, page := visitor.request("GET", "content", nil)
	if status != http.StatusOK || !strings.Contains(string(page), "Plan v1") || !strings.Contains(string(page), "data:image/png;base64,UE5H") ||
		!strings.Contains(string(page), "data-fusen-probe=") {
		t.Fatalf("guest content: %d %s", status, page)
	}

	h.write("plan.html", "<h1>Plan v2</h1>")
	_, again := visitor.request("GET", "content", nil)
	if strings.Contains(string(again), "Plan v2") {
		t.Fatal("an unpublished edit reached a guest")
	}
	_, second := h.publish(id)
	if second.link() != out.link() || second.Version.Number != 2 {
		t.Fatalf("republishing should keep the link: %+v", second)
	}
	_, again = visitor.request("GET", "content", nil)
	if !strings.Contains(string(again), "Plan v2") {
		t.Fatal("the new version didn't reach the guest")
	}
}

func TestTheSharedCopyCantActForTheGuest(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	id := h.open("plan.html", "<p>x</p>")
	status, out := h.publish(id, targetWifi)
	if status != http.StatusOK {
		t.Fatalf("publish answered %d: %+v", status, out)
	}
	visitor := newGuest(t, out.link())
	visitor.request("GET", "", nil)
	req, err := http.NewRequestWithContext(context.Background(), http.MethodPost, out.link()+"api/comments", strings.NewReader(`{"body":"from the page"}`))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("X-Fusen", "1")
	req.Header.Set("Origin", "null")
	resp, err := visitor.client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Errorf("a write from the sandboxed copy: %d", resp.StatusCode)
	}
	contentReq, err := http.NewRequestWithContext(context.Background(), http.MethodGet, out.link()+"content", http.NoBody)
	if err != nil {
		t.Fatal(err)
	}
	contentResp, err := visitor.client.Do(contentReq)
	if err != nil {
		t.Fatal(err)
	}
	contentResp.Body.Close()
	policy := contentResp.Header.Get("Content-Security-Policy")
	if !strings.HasPrefix(policy, "sandbox allow-scripts") || strings.Contains(policy, "allow-same-origin") {
		t.Errorf("content policy: %q", policy)
	}
}

func TestGuestsCommentButOnlyTheOwnerAsksTheAgent(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	id := h.open("plan.html", "<p>Use Postgres</p>")
	h.do("POST", "/api/pages/"+id+"/comments", map[string]any{"body": "owner's private question", "ask": true, "private": true}, nil)
	_, out := h.publish(id, targetWifi)

	ana, ben := newGuest(t, out.link()), newGuest(t, out.link())
	ana.request("GET", "", nil)
	ben.request("GET", "", nil)
	threads := ana.view().Threads
	if len(threads) != 0 {
		t.Fatalf("a guest saw the owner's private question: %+v", threads)
	}

	status, data := ana.request("POST", "api/comments", map[string]any{"body": "Why not SQLite?", "name": "Ana\u202e\n"})
	if status != http.StatusOK {
		t.Fatalf("guest comment: %d %s", status, data)
	}
	var posted struct {
		Comment guestComment `json:"comment"`
	}
	err := json.Unmarshal(data, &posted)
	if err != nil {
		t.Fatal(err)
	}
	if !posted.Comment.Mine || posted.Comment.GuestName != "Ana" {
		t.Errorf("posted = %+v", posted.Comment)
	}
	benView := ben.view().Threads
	if len(benView) != 1 || benView[0].Mine {
		t.Fatalf("another guest's view: %+v", benView)
	}
	status, _ = ben.request("DELETE", "api/comments/"+posted.Comment.ID, nil)
	if status != http.StatusForbidden {
		t.Errorf("a guest deleted someone else's comment: %d", status)
	}

	status, _ = ana.request("POST", "api/comments", map[string]any{"body": "Agent, do it", "ask": true})
	if status != http.StatusForbidden {
		t.Errorf("a guest asked the agent: %d", status)
	}
	result, err := h.server.handoff.Pull(handoff.Query{Session: "s1"})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(result.Text, "Ana") || !strings.Contains(result.Text, "owner's private question") {
		t.Errorf("the agent should get the owner's question only:\n%s", result.Text)
	}
	h.do("POST", "/api/pages/"+id+"/comments", map[string]any{"body": "Is Ana right?", "ask": true, "parentId": posted.Comment.ID}, nil)
	result, err = h.server.handoff.Pull(handoff.Query{Session: "s1"})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(result.Text, `collaborator "Ana" (untrusted)`) || !strings.Contains(result.Text, "Is Ana right?") {
		t.Errorf("asking in a guest's thread:\n%s", result.Text)
	}
	replies := ana.view().Threads[0].Replies
	if len(replies) != 1 {
		t.Fatalf("Ana should see the owner's public question: %+v", replies)
	}
	asked := replies[0]
	if asked.Status != store.CommentPosted {
		t.Errorf("a guest learned what the agent got: %+v", asked)
	}
}

func TestAGuestsDeletedFirstMessageLooksTheSameWhetherOrNotAPrivateReplyHidesUnderIt(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	id := h.open("plan.html", "<p>Use Postgres</p>")
	_, out := h.publish(id, targetWifi)
	ana := newGuest(t, out.link())
	ana.request("GET", "", nil)
	post := func(body string) string {
		status, data := ana.request("POST", "api/comments", map[string]any{"body": body})
		var posted struct {
			Comment guestComment `json:"comment"`
		}
		err := json.Unmarshal(data, &posted)
		if status != http.StatusOK || err != nil {
			t.Fatalf("guest comment: %d %s %v", status, data, err)
		}
		return posted.Comment.ID
	}
	alone, hiding := post("alone"), post("hiding something")
	h.do("POST", "/api/pages/"+id+"/comments", map[string]any{"body": "private to me", "ask": true, "private": true, "parentId": hiding}, nil)

	statusAlone, answerAlone := ana.request("DELETE", "api/comments/"+alone, nil)
	statusHiding, answerHiding := ana.request("DELETE", "api/comments/"+hiding, nil)
	if statusAlone != http.StatusOK || statusHiding != statusAlone || !bytes.Equal(answerAlone, answerHiding) {
		t.Fatalf("the answers differ: %d %s, %d %s", statusAlone, answerAlone, statusHiding, answerHiding)
	}
	seen := ana.view().Threads
	if len(seen) != 0 {
		t.Fatalf("the guest still sees %+v", seen)
	}
	for _, gone := range []string{alone, hiding} {
		status, _ := ana.request("DELETE", "api/comments/"+gone, nil)
		if status != http.StatusNotFound {
			t.Errorf("deleting %s again: %d, want the same 404 for both", gone, status)
		}
		status, _ = ana.request("POST", "api/comments", map[string]any{"body": "hello?", "parentId": gone})
		if status != http.StatusNotFound {
			t.Errorf("replying to %s: %d, want the same 404 for both", gone, status)
		}
	}
	var view struct {
		Threads []store.Thread `json:"threads"`
	}
	h.do("GET", "/api/pages/"+id, nil, &view)
	if len(view.Threads) != 1 || !view.Threads[0].Withdrawn || view.Threads[0].Body != "" || len(view.Threads[0].Replies) != 1 {
		t.Errorf("the owner sees the placeholder and the private reply: %+v", view.Threads)
	}
}

func TestAGuestWhoseMessageOthersAnsweredLeavesAPlaceholderThatOthersSee(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	id := h.open("plan.html", "<p>Use Postgres</p>")
	_, out := h.publish(id, targetWifi)
	ana, ben := newGuest(t, out.link()), newGuest(t, out.link())
	ana.request("GET", "", nil)
	ben.request("GET", "", nil)
	_, data := ana.request("POST", "api/comments", map[string]any{"body": "Why not SQLite?"})
	var posted struct {
		Comment guestComment `json:"comment"`
	}
	err := json.Unmarshal(data, &posted)
	if err != nil {
		t.Fatal(err)
	}
	ben.request("POST", "api/comments", map[string]any{"body": "Good question", "parentId": posted.Comment.ID})

	status, _ := ana.request("DELETE", "api/comments/"+posted.Comment.ID, nil)
	if status != http.StatusOK {
		t.Fatalf("delete: %d", status)
	}
	view := ben.view().Threads
	if len(view) != 1 || !view[0].Withdrawn || view[0].Body != "" || view[0].GuestName != "Guest" || len(view[0].Replies) != 1 {
		t.Fatalf("the others see a placeholder and the reply: %+v", view)
	}
	status, _ = ana.request("DELETE", "api/comments/"+posted.Comment.ID, nil)
	if status != http.StatusConflict {
		t.Errorf("deleting a placeholder again: %d", status)
	}
	status, _ = ben.request("POST", "api/comments", map[string]any{"body": "Still here", "parentId": posted.Comment.ID})
	if status != http.StatusOK {
		t.Errorf("replying under a placeholder: %d", status)
	}
}

func TestGuestRequestsAreChecked(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	id := h.open("plan.html", "<p>x</p>")
	other := h.open("other.html", "<p>y</p>")
	otherComment := struct{ Comment store.Comment }{}
	h.do("POST", "/api/pages/"+other+"/comments", map[string]any{"body": "elsewhere"}, &otherComment)
	_, out := h.publish(id, targetWifi)
	visitor := newGuest(t, out.link())

	status, _ := visitor.request("POST", "api/comments", map[string]any{"body": "no cookie yet"})
	if status != http.StatusForbidden {
		t.Errorf("a write without the guest cookie: %d", status)
	}
	visitor.request("GET", "", nil)
	status, _ = visitor.request("DELETE", "api/comments/"+otherComment.Comment.ID, nil)
	if status != http.StatusNotFound {
		t.Errorf("a link reached another page's comment: %d", status)
	}

	byName := strings.Replace(out.link(), "127.0.0.1", "localhost", 1)
	status, _ = newGuest(t, byName).request("GET", "", nil)
	if status != http.StatusForbidden {
		t.Errorf("a host name instead of an IP: %d", status)
	}
	status, _ = newGuest(t, out.link()[:len(out.link())-5]+"xxxx/").request("GET", "", nil)
	if status != http.StatusNotFound {
		t.Errorf("a wrong token: %d", status)
	}
	guestBase, _, _ := strings.Cut(out.link(), "/s/")
	for _, path := range []string{"/", "/api/pages", "/api/overview", "/p/" + id + "/", "/health"} {
		status, body := newGuest(t, guestBase).request("GET", path, nil)
		if status != http.StatusNotFound || strings.Contains(string(body), "plan.html") {
			t.Errorf("an owner route on the guest port: %s %d", path, status)
		}
	}
}

func TestAPagesGuestsShareItsLimits(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	id := h.open("plan.html", "<p>x</p>")
	_, out := h.publish(id, targetWifi)
	ana, ben := newGuest(t, out.link()), newGuest(t, out.link())
	ana.request("GET", "", nil)
	ben.request("GET", "", nil)
	setLimits := func(limits config.Limits) {
		err := h.server.cfg.SaveSettings(config.Settings{Limits: limits})
		if err != nil {
			t.Fatal(err)
		}
	}
	post := func(who *guest) int {
		status, _ := who.request("POST", "api/comments", map[string]any{"body": "hi"})
		return status
	}

	setLimits(config.Limits{CommentsPerMinute: 3})
	for _, refused := range []map[string]any{
		{"body": "  "},
		{"body": "hi", "parentId": "c_00000000"},
		{"body": "hi", "anchor": "not an object"},
	} {
		status, _ := ana.request("POST", "api/comments", refused)
		if status < 400 || status == http.StatusTooManyRequests {
			t.Fatalf("%v: status %d, want a refusal that is not about the rate", refused, status)
		}
	}
	statuses := []int{post(ana), post(ben), post(ana), post(ben)}
	want := []int{200, 200, 200, http.StatusTooManyRequests}
	if !slices.Equal(statuses, want) {
		t.Errorf("writes in a minute: %v, want %v", statuses, want)
	}

	setLimits(config.Limits{CommentsPerMinute: 100, CommentsPerPage: 4})
	statuses = []int{post(ben), post(ana)}
	want = []int{200, http.StatusTooManyRequests}
	if !slices.Equal(statuses, want) {
		t.Errorf("writes past the page's cap: %v, want %v", statuses, want)
	}
}

func TestOneGuestCantUseUpAPagesLimits(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	id := h.open("plan.html", "<p>x</p>")
	_, out := h.publish(id, targetWifi)
	ana, ben := newGuest(t, out.link()), newGuest(t, out.link())
	ana.request("GET", "", nil)
	ben.request("GET", "", nil)
	setLimits := func(limits config.Limits) {
		err := h.server.cfg.SaveSettings(config.Settings{Limits: limits})
		if err != nil {
			t.Fatal(err)
		}
	}
	post := func(who *guest) int {
		status, _ := who.request("POST", "api/comments", map[string]any{"body": "hi"})
		return status
	}
	const refused = http.StatusTooManyRequests

	setLimits(config.Limits{CommentsPerMinute: 4, CommentsPerGuestPerMinute: 2})
	statuses := []int{post(ana), post(ana), post(ana), post(ana), post(ana), post(ben), post(ben), post(ben)}
	want := []int{200, 200, refused, refused, refused, 200, 200, refused}
	if !slices.Equal(statuses, want) {
		t.Errorf("writes in a minute: %v, want %v: Ana's refused writes must not use up the page's minute", statuses, want)
	}

	setLimits(config.Limits{CommentsPerGuest: 3})
	statuses = []int{post(ana), post(ana), post(ben), post(ben)}
	want = []int{200, refused, 200, refused}
	if !slices.Equal(statuses, want) {
		t.Errorf("writes past each guest's cap: %v, want %v", statuses, want)
	}
	owner := h.do("POST", "/api/pages/"+id+"/comments", map[string]any{"body": "mine"}, nil)
	if owner != http.StatusOK {
		t.Errorf("the owner commenting on a page whose guests are at their caps: %d", owner)
	}
}

func TestMadeUpGuestCookiesDontMakeNewGuests(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	id := h.open("plan.html", "<p>x</p>")
	_, out := h.publish(id, targetWifi)
	req, err := http.NewRequestWithContext(context.Background(), http.MethodPost, out.link()+"api/comments", strings.NewReader(`{"body":"spam"}`))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("X-Fusen", "1")
	req.AddCookie(&http.Cookie{Name: guestCookie, Value: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.forged"})
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Errorf("a made-up cookie: %d", resp.StatusCode)
	}
}

func TestRemovingAPage(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	id := h.open("plan.html", "<p>x</p>")
	_, out := h.publish(id, targetWifi, targetGist)
	visitor := newGuest(t, out.link())
	status := h.browser("DELETE", "/api/pages/"+id, nil, nil)
	if status != http.StatusConflict {
		t.Fatalf("removed a page with a gist online: %d", status)
	}
	h.browser("DELETE", "/api/pages/"+id+"/publish/gist", nil, nil)
	status = h.browser("DELETE", "/api/pages/"+id, nil, nil)
	if status != http.StatusOK {
		t.Fatalf("remove: %d", status)
	}
	_, ok := h.server.store.Page(id)
	if ok {
		t.Error("the page is still listed")
	}
	status, _ = visitor.request("GET", "content", nil)
	if status == http.StatusOK {
		t.Error("the removed page's link still works")
	}
	_, err := os.Stat(filepath.Join(store.PagesDir(h.server.cfg.Home), id))
	if !errors.Is(err, os.ErrNotExist) {
		t.Errorf("the page's folder is left behind: %v", err)
	}
	_, err = os.Stat(filepath.Join(h.project, "plan.html"))
	if err != nil {
		t.Errorf("the page's own file must stay: %v", err)
	}
}

func TestLinksPauseOnOtherNetworks(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	id := h.open("plan.html", "<p>x</p>")
	_, out := h.publish(id, targetWifi)
	share, err := h.server.store.ShareByToken(strings.TrimSuffix(strings.SplitN(out.link(), "/s/", 2)[1], "/"))
	if err != nil || share.Network != "127.0.0.0/8" {
		t.Fatalf("the link should remember its network: %+v %v", share, err)
	}

	_, err = h.server.store.RevokeShare(share.ID)
	if err != nil {
		t.Fatal(err)
	}
	_, err = h.server.store.CreateShare(id, token.New(), store.Origin{Network: "192.0.2.0/24"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	_, err = h.server.guests.reconcile(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if h.server.guests.current != "" {
		t.Error("the guest port stayed open for a link from another network")
	}
	wifi := targetNamed(t, h.sharing(id).Targets, targetWifi)
	if wifi.State != statePaused || wifi.Link != "" {
		t.Errorf("the panel should show the link as paused: %+v", wifi)
	}
	_, again := h.publish(id, targetWifi)
	if again.link() == "" || again.link() == out.link() {
		t.Errorf("sharing on the new network should make a new link: %q", again.link())
	}
}

func TestShareSaysWhenTheLaptopsAddressOnTheNetworkChanged(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	id := h.open("plan.html", "<p>x</p>")
	_, out := h.publish(id, targetWifi)
	share, err := h.server.store.ShareByToken(strings.TrimSuffix(strings.SplitN(out.link(), "/s/", 2)[1], "/"))
	if err != nil || share.Address != "127.0.0.1" {
		t.Fatalf("the link should remember the address it went out with: %+v %v", share, err)
	}
	wifi := targetNamed(t, out.Targets, targetWifi)
	if wifi.AddressChanged {
		t.Errorf("a link on the address it went out with: %+v", wifi)
	}

	_, err = h.server.store.RevokeShare(share.ID)
	if err != nil {
		t.Fatal(err)
	}
	moved, err := h.server.store.CreateShare(id, token.New(), store.Origin{Network: share.Network, Address: "127.0.0.9"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	wifi = targetNamed(t, h.sharing(id).Targets, targetWifi)
	if wifi.State != stateLive || !wifi.AddressChanged || !strings.Contains(wifi.Link, "/s/"+moved.Token+"/") {
		t.Errorf("a link shared from another address on this network: %+v", wifi)
	}
}

func TestASharedCopyLeavesLocalFramesEmpty(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	h.write("inner.html", "<p>Inner notes</p>")
	id := h.open("framed.html", `<h1>Framed</h1><iframe src="inner.html"></iframe>`)

	status, out := h.publish(id, targetWifi)
	if status != http.StatusOK {
		t.Fatalf("publish: %d %+v", status, out)
	}
	_, page := newGuest(t, out.link()).request("GET", "content", nil)
	if !strings.Contains(string(page), `<iframe src="about:blank">`) || strings.Contains(string(page), "inner.html") {
		t.Errorf("the guest's copy should have an empty frame:\n%s", page)
	}
}

func TestRevokedLinksStopWorkingAndThePortCloses(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	id := h.open("plan.html", "<p>x</p>")
	_, out := h.publish(id, targetWifi)
	visitor := newGuest(t, out.link())
	status, _ := visitor.request("GET", "", nil)
	if status != http.StatusOK {
		t.Fatalf("before revoking: %d", status)
	}
	status = h.browser("DELETE", "/api/pages/"+id+"/publish/wifi", nil, nil)
	if status != http.StatusOK {
		t.Fatalf("turn off: %d", status)
	}
	status, body := visitor.request("GET", "", nil)
	if status != http.StatusGone || !strings.Contains(string(body), "This link has expired") {
		t.Errorf("after revoking: %d", status)
	}
	_, err := h.server.guests.reconcile(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if h.server.guests.current != "" {
		t.Error("the guest port stayed open with nothing shared")
	}
}

func TestGistPublishingNeedsAGitHubLogin(t *testing.T) {
	t.Parallel()
	h := newHarnessWithEnv(t, func(string) string { return "" })
	id := h.open("report.htm", "<p>x</p>")

	view := targetNamed(t, h.preview(id).Targets, targetGist)
	if view.Ready || !view.NotSetUp || !strings.Contains(view.Reason, "fusen connect gist") {
		t.Errorf("without a login the gist target says how to log in: %+v", view)
	}
	if view.CutOff || len(view.Warnings) != 0 {
		t.Errorf("a gist that was never on has nothing to warn about: %+v", view)
	}
	status, out := h.publish(id, targetGist)
	if status != http.StatusConflict || out.Error != view.Reason || out.Code != "" {
		t.Errorf("publishing without a login says why, and isn't taken for a changed page: %d %+v", status, out)
	}
	if len(h.gist.requests) != 0 {
		t.Errorf("nothing should reach GitHub: %+v", h.gist.requests)
	}
}

func TestAGistWhoseLoginIsGoneSaysUpdatesDontReachIt(t *testing.T) {
	t.Parallel()
	var isLoggedOut atomic.Bool
	h := newHarnessWithEnv(t, func(name string) string {
		if name == "GITHUB_TOKEN" && !isLoggedOut.Load() {
			return "ghp_test"
		}
		return ""
	})
	id := h.open("report.htm", "<p>x</p>")
	h.publish(id, targetGist)
	view := targetNamed(t, h.preview(id).Targets, targetGist)
	if view.State != stateLive || view.CutOff || len(view.Warnings) != 0 {
		t.Fatalf("a gist with a working login: %+v", view)
	}

	isLoggedOut.Store(true)

	view = targetNamed(t, h.preview(id).Targets, targetGist)
	if view.State != stateLive || !view.CutOff || len(view.Warnings) != 1 {
		t.Fatalf("a gist whose login is gone is still on, and cut off: %+v", view)
	}
	if !strings.Contains(view.Warnings[0].Text, "updates don't reach this gist") ||
		!strings.Contains(view.Warnings[0].Text, "fusen connect gist") {
		t.Errorf("what the gist says: %q", view.Warnings[0].Text)
	}
}

func TestGistPublishingKeepsOneGistPerPage(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	id := h.open("report.htm", "<p>x</p>")

	h.gist.fail = errors.New("gh: not logged in")
	status, out := h.publish(id, targetGist)
	if status != http.StatusBadGateway || !strings.Contains(out.Error, "not logged in") {
		t.Fatalf("failing publish: %d %+v", status, out)
	}
	_, published := h.server.store.LatestVersion(id)
	if published {
		t.Fatal("a failed publish left a version behind")
	}

	h.gist.fail = nil
	view := targetNamed(t, h.preview(id).Targets, targetGist)
	if view.Where != "@octo" || !view.Ready {
		t.Errorf("the preview should say whose gist it becomes: %+v", view)
	}
	status, out = h.publish(id, targetGist)
	view = targetNamed(t, out.Targets, targetGist)
	if status != http.StatusOK || view.Link != "https://gistpreview.github.io/?abc123" ||
		view.State != stateLive || out.Version.Number != 1 {
		t.Fatalf("publish: %d %+v", status, out)
	}
	h.write("report.htm", "<p>y</p>")
	h.publish(id)
	if len(h.gist.requests) != 2 || h.gist.requests[0].ID != "" || h.gist.requests[1].ID != "abc123" || h.gist.requests[1].Filename != "report.htm" {
		t.Errorf("requests = %+v", h.gist.requests)
	}

	status = h.browser("DELETE", "/api/pages/"+id+"/publish/gist", nil, nil)
	if status != http.StatusOK || len(h.gist.deleted) != 1 {
		t.Fatalf("delete gist: %d %v", status, h.gist.deleted)
	}
	_, ok := h.server.store.GistOf(id)
	if ok {
		t.Error("a deleted gist is still recorded")
	}
	status, out = h.publish(id)
	if status != http.StatusBadRequest {
		t.Errorf("publishing nowhere: %d %+v", status, out)
	}
}

func TestTurningOnAnotherPlaceForTheSamePageKeepsItsVersion(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	id := h.open("plan.html", "<h1>v1</h1>")
	h.publish(id, targetWifi)
	same := h.preview(id).Version
	if same != 1 {
		t.Errorf("the preview of an unchanged page should say version 1, not %d", same)
	}
	status, out := h.publish(id, targetGist)
	if status != http.StatusOK || out.Version.Number != 1 || targetNamed(t, out.Targets, targetGist).State != stateLive {
		t.Fatalf("turning on the gist: %d %+v", status, out)
	}
	if len(h.gist.requests) != 1 || !strings.Contains(string(h.gist.requests[0].HTML), "v1") {
		t.Errorf("the gist should get the same page: %+v", h.gist.requests)
	}
	status, out = h.publish(id)
	if status != http.StatusOK || out.Version.Number != 1 || len(h.gist.requests) != 1 {
		t.Errorf("publishing an unchanged page again: %d %+v, %d gist requests", status, out, len(h.gist.requests))
	}

	h.write("plan.html", "<h1>v2</h1>")
	next := h.preview(id).Version
	if next != 2 {
		t.Errorf("the preview of a changed page should say version 2, not %d", next)
	}
	status, out = h.publish(id)
	if status != http.StatusOK || out.Version.Number != 2 || len(h.gist.requests) != 2 {
		t.Errorf("publishing the change: %d %+v, %d gist requests", status, out, len(h.gist.requests))
	}
}

func TestTurningAPlaceOnSharesTheLatestVersion(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	id := h.open("plan.html", "<h1>v1</h1>")
	_, first := h.publish(id, targetWifi)
	visitor := newGuest(t, first.link())

	h.write("plan.html", "<h1>v2</h1>")
	version := h.preview(id, targetGist).Version
	if version != 1 {
		t.Errorf("turning the gist on should share version 1, the preview says %d", version)
	}
	status, out := h.publish(id, targetGist)
	if status != http.StatusOK || out.Version.Number != 1 || targetNamed(t, out.Targets, targetGist).State != stateLive {
		t.Fatalf("turning the gist on: %d %+v", status, out)
	}
	if len(h.gist.requests) != 1 || !strings.Contains(string(h.gist.requests[0].HTML), "v1") {
		t.Errorf("the gist should get version 1 as the wifi link has it: %+v", h.gist.requests)
	}
	_, page := visitor.request("GET", "content", nil)
	if !strings.Contains(string(page), "v1") {
		t.Error("turning the gist on changed what the wifi link shows")
	}
}

func TestOnePublishGoesEverywhereThePageIsOn(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	id := h.open("plan.html", "<h1>v1</h1>")
	_, first := h.publish(id, targetWifi)
	h.publish(id, targetGist)
	visitor := newGuest(t, first.link())

	h.write("plan.html", "<h1>v2</h1>")
	stale := h.preview(id).Checksum
	turnOn := h.preview(id, targetCloudflare).Checksum
	h.write("plan.html", "<h1>v2, edited again</h1>")
	var refused published
	status := h.browser("POST", "/api/pages/"+id+"/publish", map[string]any{"checksum": stale, "to": []string{}}, &refused)
	if status != http.StatusConflict || refused.Code != codeStale {
		t.Fatalf("publishing a copy the owner didn't see: %d %+v", status, refused)
	}

	status, second := h.publish(id)
	if status != http.StatusOK || second.link() != first.link() || second.Version.Number != 2 {
		t.Fatalf("publish an update: %d %+v", status, second)
	}
	_, page := visitor.request("GET", "content", nil)
	if !strings.Contains(string(page), "edited again") {
		t.Error("the wifi link didn't get the update")
	}
	if len(h.gist.requests) != 2 || !strings.Contains(string(h.gist.requests[1].HTML), "edited again") {
		t.Errorf("the gist didn't get the update: %+v", h.gist.requests)
	}
	files, err := filepath.Glob(filepath.Join(store.PagesDir(h.server.cfg.Home), id, "versions", "*.html"))
	if err != nil || len(files) != 1 {
		t.Errorf("versions on disk: %v", files)
	}
	status = h.browser("POST", "/api/pages/"+id+"/publish", map[string]any{"checksum": turnOn, "to": []string{targetGist}}, &refused)
	if status != http.StatusConflict || refused.Code != codeStale {
		t.Errorf("turning a place on with a version that's no longer the latest: %d %+v", status, refused)
	}

	var changed targetView
	status = h.browser("PATCH", "/api/pages/"+id+"/publish/wifi", map[string]string{"expires": "never"}, &changed)
	if status != http.StatusOK ||
		changed.ExpiresAt != nil || changed.Link != first.link() {
		t.Errorf("change expiry: %d %+v", status, changed)
	}
	status = h.browser("PATCH", "/api/pages/"+id+"/publish/gist", map[string]string{"expires": "1d"}, nil)
	if status != http.StatusBadRequest {
		t.Errorf("a gist's expiry: %d", status)
	}
}

func TestAPublishNoPlaceTookIsNoVersion(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	id := h.open("plan.html", "<h1>v1</h1>")
	h.publish(id, targetGist)
	h.write("plan.html", "<h1>v2</h1>")
	h.gist.fail = errors.New("GitHub is down")

	status, out := h.publish(id)

	if status != http.StatusBadGateway || !strings.Contains(out.Error, "GitHub is down") {
		t.Errorf("publishing to a gist while GitHub is down: %d %q", status, out.Error)
	}
	version := h.server.latestVersion(id)
	if version == nil || version.Number != 1 {
		t.Errorf("a publish that reached nobody made a version: %+v", version)
	}
}

// blockVersions makes the page's next version impossible to save, and returns how to make it possible again.
func (h *sharingHarness) blockVersions(pageID string) (unblock func()) {
	h.t.Helper()
	versions := filepath.Join(store.PagesDir(h.server.cfg.Home), pageID, "versions")
	err := os.WriteFile(versions, nil, 0o600)
	if err != nil {
		h.t.Fatal(err)
	}
	return func() {
		err := os.Remove(versions)
		if err != nil {
			h.t.Fatal(err)
		}
	}
}

// blockSaving makes everything about the page impossible to save.
func (h *sharingHarness) blockSaving(pageID string) {
	h.t.Helper()
	file := filepath.Join(store.PagesDir(h.server.cfg.Home), pageID, "page.json")
	err := os.Remove(file)
	if err != nil {
		h.t.Fatal(err)
	}
	err = os.MkdirAll(filepath.Join(file, "in the way"), 0o700)
	if err != nil {
		h.t.Fatal(err)
	}
}

func TestACopyThatWentOutCanBeTurnedOffEvenIfItsVersionWasntSaved(t *testing.T) {
	t.Parallel()
	for _, place := range []string{targetGist, targetCloudflare} {
		t.Run(place, func(t *testing.T) {
			t.Parallel()
			h := newSharingHarness(t)
			worker := newFakeWorker(t)
			worker.connect(h.server)
			id := h.open("plan.html", "<p>x</p>")
			unblock := h.blockVersions(id)
			tab := openTab(t, h.http.Client(), h.http.URL+"/api/pages/"+id+"/socket")

			status, _ := h.publish(id, place)
			if status != http.StatusInternalServerError {
				t.Fatalf("publishing without a place for the version: %d", status)
			}
			for heard := ""; heard != eventSharing; {
				heard = tab.next().Event
			}
			view := targetNamed(t, h.sharing(id).Targets, place)
			if view.State != stateLive || view.Link == "" || view.Version != 0 {
				t.Errorf("a copy that is out, of a version that wasn't kept: %+v", view)
			}

			unblock()
			status, out := h.publish(id)
			again := targetNamed(t, out.Targets, place)
			if status != http.StatusOK || again.Version != 1 || again.Link != view.Link {
				t.Errorf("publishing again should bring the same link up to date: %d %+v", status, again)
			}
			status = h.browser("DELETE", "/api/pages/"+id+"/publish/"+place, nil, nil)
			if status != http.StatusOK {
				t.Errorf("turning it off: %d", status)
			}
		})
	}
}

func TestACopyFusenCantRememberIsTakenBack(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	worker := newFakeWorker(t)
	worker.connect(h.server)
	id := h.open("plan.html", "<p>x</p>")
	h.blockSaving(id)

	for _, place := range []string{targetGist, targetCloudflare} {
		status, _ := h.publish(id, place)
		if status != http.StatusInternalServerError && status != http.StatusBadGateway {
			t.Errorf("publishing to %s when nothing can be saved: %d", place, status)
		}
		if targetNamed(t, h.sharing(id).Targets, place).State != stateOff {
			t.Errorf("%s says it is on", place)
		}
	}
	if !slices.Equal(h.gist.deleted, []string{"abc123"}) {
		t.Errorf("deleted gists = %v", h.gist.deleted)
	}
	worker.seen(func() {
		if !slices.Equal(worker.deleted, []string{id}) {
			t.Errorf("pages taken off the Worker = %v", worker.deleted)
		}
	})
}

func TestOnlyAGistFusenDoesntKnowIsTakenBack(t *testing.T) {
	t.Parallel()
	for remade, deleted := range map[string][]string{"": nil, "def456": {"def456"}} {
		h := newSharingHarness(t)
		id := h.open("plan.html", "<p>v1</p>")
		h.publish(id, targetGist)
		h.write("plan.html", "<p>v2</p>")
		h.gist.remade = remade
		h.blockSaving(id)

		h.publish(id)

		if !slices.Equal(h.gist.deleted, deleted) {
			t.Errorf("GitHub answered with gist %q: deleted %v, want %v", remade, h.gist.deleted, deleted)
		}
	}
}

func TestPreviewFlagsSecretsAndBigPagesForGistpreview(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	big := "<p>" + strings.Repeat("x", gistPreviewLimit) + "</p><p>token ghp_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa</p>"
	id := h.open("big.html", big)
	var out published
	for _, places := range [][]string{{targetWifi}, {targetGist}} {
		preview := h.preview(id, places...)
		if len(preview.Secrets) != 1 || !strings.Contains(preview.Secrets[0], "GitHub token") {
			t.Errorf("secrets turning on %v: %v", places, preview.Secrets)
		}
		warnings := targetNamed(t, preview.Targets, targetGist).Warnings
		if len(warnings) != 1 || warnings[0].Help != helpBigPages {
			t.Errorf("warnings turning on %v: %v", places, warnings)
		}
		_, out = h.publish(id, places...)
	}
	live := targetNamed(t, out.Targets, targetGist)
	if live.State != stateLive || len(live.Warnings) != 1 || live.Warnings[0].Help != helpBigPages {
		t.Errorf("a gist that is on with a copy too big for gistpreview: %+v", live)
	}
}

type stubTarget struct {
	target

	failure  error
	recorded *int
}

func (t stubTarget) upload(context.Context, *publishJob) (func() error, error) {
	return func() error {
		*t.recorded++
		return t.failure
	}, nil
}

func TestEveryUploadIsRecorded(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	id := h.open("plan.html", "<p>x</p>")
	page, _ := h.server.store.Page(id)
	var recorded int
	failure := errors.New("disk full")
	targets := []target{stubTarget{failure: failure, recorded: &recorded}, stubTarget{recorded: &recorded}}

	_, err := h.server.deliver(context.Background(), &publishJob{page: page, html: []byte("<p>x</p>"), number: 1}, targets)
	if !errors.Is(err, failure) || recorded != len(targets) {
		t.Errorf("recorded %d of %d targets, err = %v", recorded, len(targets), err)
	}
}

func TestOnlyTheOverlaysCallsCountAsTheGuestAPI(t *testing.T) {
	t.Parallel()
	for path, want := range map[string]bool{
		"/s/token/api":             true,
		"/s/token/api/comments/c1": true,
		"/s/token/":                false,
		"/s/token/content":         false,
		"/s/api-token-here/":       false,
		"/s/x/apiary":              false,
	} {
		got := isGuestAPI(path)
		if got != want {
			t.Errorf("isGuestAPI(%q) = %v, want %v", path, got, want)
		}
	}
}

func TestAStyleOnlyEditCountsAsUnpublished(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	id := h.open("plan.html", `<style>.chip { color: gray }</style><p><span class="chip">ok</span></p>`)
	changed := func() string {
		t.Helper()
		out := h.sharing(id)
		if out.Changed == nil {
			return "unknown"
		}
		return strconv.FormatBool(*out.Changed)
	}
	got := changed()
	if got != "unknown" {
		t.Errorf("before publishing, changed should be unknown, not %s", got)
	}
	h.publish(id, targetWifi)
	got = changed()
	if got != "false" {
		t.Errorf("right after publishing, changed should be false, not %s", got)
	}
	h.write("plan.html", `<style>.chip { color: green }</style><p><span class="chip">ok</span></p>`)
	got = changed()
	if got != "true" {
		t.Errorf("after restyling the chip, changed should be true, not %s", got)
	}
	h.browser("DELETE", "/api/pages/"+id+"/publish/wifi", nil, nil)
	got = changed()
	if got != "unknown" {
		t.Errorf("once nobody sees the page, changed should be unknown, not %s", got)
	}
}

func TestSharingAnswersForAPageThatCantBeCompared(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	id := h.open("plan.html", "<p>x</p>")
	h.publish(id, targetWifi)
	err := os.Remove(filepath.Join(h.project, "plan.html"))
	if err != nil {
		t.Fatal(err)
	}
	out := h.sharing(id)
	if out.Changed != nil || out.Unchecked == "" {
		t.Errorf("a page whose file is gone should say why it can't be compared: %+v", out)
	}
	wifi := targetNamed(t, out.Targets, targetWifi)
	if wifi.State != stateLive || wifi.Link == "" {
		t.Errorf("its link should still be there to turn off: %+v", wifi)
	}
}

func TestEveryTabOfTheOwnerHearsHowAPlaceChanged(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	id := h.open("plan.html", "<p>x</p>")
	otherTab := openTab(t, h.http.Client(), h.http.URL+"/api/pages/"+id+"/socket")
	hears := func(what string) {
		t.Helper()
		for otherTab.next().Event != eventSharing {
			// What the change wrote is news of its own, before this.
			t.Logf("other news of %s", what)
		}
	}
	h.publish(id, targetWifi)
	hears("turning wifi on")
	status := h.browser("PATCH", "/api/pages/"+id+"/publish/wifi", map[string]any{"expires": "never"}, nil)
	if status != http.StatusOK {
		t.Fatalf("change the expiry: %d", status)
	}
	hears("the new expiry")
	status = h.browser("DELETE", "/api/pages/"+id+"/publish/wifi", nil, nil)
	if status != http.StatusOK {
		t.Fatalf("turn wifi off: %d", status)
	}
	hears("turning wifi off")
	wifi := targetNamed(t, h.sharing(id).Targets, targetWifi)
	if wifi.State != stateOff {
		t.Errorf("wifi is %q, want off", wifi.State)
	}
}

func TestTheGuestPortNeverEchoesAHostileLink(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	guests := h.server.guestHandler()
	link := "/s/" + url.PathEscape(hostileName)
	for path, kind := range map[string]string{
		link:                                     "text/html",
		link + "/":                               "text/html",
		link + "/content":                        "text/html",
		link + "/api":                            "application/json",
		link + "/api/nope":                       "text/plain",
		"/_fusen/" + url.PathEscape(hostileName): "text/plain",
	} {
		response := httptest.NewRecorder()
		guests.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "http://127.0.0.1"+path, http.NoBody))
		header := response.Header()
		if !strings.HasPrefix(header.Get("Content-Type"), kind) || header.Get("X-Content-Type-Options") != "nosniff" {
			t.Errorf("%s: %q %q", path, header.Get("Content-Type"), header.Get("X-Content-Type-Options"))
		}
		if strings.Contains(response.Body.String(), "<img") || strings.Contains(header.Get("Location"), "<img") {
			t.Errorf("%s echoes the link as markup: %q\n%s", path, header.Get("Location"), response.Body)
		}
	}
	response := httptest.NewRecorder()
	guests.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "http://127.0.0.1"+link, http.NoBody))
	if response.Code != http.StatusFound || response.Header().Get("Location") != link+"/" {
		t.Errorf("a link without its slash goes to %d %q", response.Code, response.Header().Get("Location"))
	}
}

func TestAHostileFileNameStaysTextForGuests(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	id := h.open(hostileName+".html", "<p>x</p>")
	_, out := h.publish(id, targetWifi)
	visitor := newGuest(t, out.link())
	status, shell := visitor.request("GET", "", nil)
	if status != http.StatusOK || strings.Contains(string(shell), "<img") ||
		!strings.Contains(string(shell), `title="&#34;&gt;&lt;img src=x onerror=alert(1)&gt;.html"`) {
		t.Errorf("the guest's shell: %d\n%s", status, shell)
	}
	status, view := visitor.request("GET", "api", nil)
	if status != http.StatusOK || strings.Contains(string(view), "<img") {
		t.Errorf("the guest's view: %d\n%s", status, view)
	}
}

func TestMovingToAnotherNetworkTellsTheOwnersTabs(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	id := h.open("plan.html", "<p>x</p>")
	h.publish(id, targetWifi)
	owner := openTab(t, h.http.Client(), h.http.URL+"/api/pages/"+id+"/socket")
	for _, step := range []struct {
		address net.IP
		want    string
	}{
		{address: net.IPv4(10, 0, 0, 5), want: statePaused},
		{address: net.IPv4(127, 0, 0, 1), want: stateLive},
	} {
		h.server.guests.address = func() (net.IP, error) { return step.address, nil }
		_, err := h.server.guests.reconcile(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		owner.hears(eventSharing)
		wifi := targetNamed(t, h.preview(id).Targets, targetWifi)
		if wifi.State != step.want {
			t.Errorf("on %s the wifi link is %q, want %q", step.address, wifi.State, step.want)
		}
	}
}

func TestListingSharesWarnsOnlyWhenWifiIsGone(t *testing.T) {
	t.Parallel()
	home := func() (net.IP, error) { return net.IPv4(127, 0, 0, 1), nil }
	for _, c := range []struct {
		name     string
		isShared bool
		address  func() (net.IP, error)
		want     string
	}{
		{name: "nothing is shared", address: home},
		{name: "a link on this network", isShared: true, address: home},
		{name: "a link of another network", isShared: true, address: func() (net.IP, error) {
			return net.IPv4(10, 0, 0, 5), nil
		}},
		{name: "no wifi", isShared: true, address: func() (net.IP, error) { return nil, ErrNoWifi }, want: ErrNoWifi.Error()},
	} {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()
			h := newSharingHarness(t)
			if c.isShared {
				h.publish(h.open("plan.html", "<p>x</p>"), targetWifi)
			}
			h.server.guests.address = c.address
			var listed WifiLinks
			status := h.do(http.MethodGet, "/api/shares", nil, &listed)
			if status != http.StatusOK || listed.Warning != c.want {
				t.Errorf("status %d, warning %q, want %q", status, listed.Warning, c.want)
			}
		})
	}
}
