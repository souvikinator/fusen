package server

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net"
	"net/http"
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
	"github.com/souvikinator/fusen/internal/store"
)

func quietLogger() *slog.Logger { return slog.New(slog.DiscardHandler) }

type harness struct {
	t       *testing.T
	server  *Server
	http    *httptest.Server
	content *httptest.Server
	project string
}

func newHarness(t *testing.T) *harness {
	t.Helper()
	project := t.TempDir()
	cfg := config.Config{Port: 4747, GuestPort: 0, ContentPort: 4749, Home: t.TempDir()}
	s, err := New(Options{Config: cfg, Version: "test", Logger: quietLogger()})
	if err != nil {
		t.Fatal(err)
	}
	return startHarness(t, s, project)
}

func startHarness(t *testing.T, s *Server, project string) *harness {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	var running sync.WaitGroup
	for _, run := range []func(context.Context){s.watcher.Run, s.cloudSync.run} {
		running.Go(func() { run(ctx) })
	}
	ts := httptest.NewServer(s.ownerHandler())
	content := httptest.NewServer(s.contentHandler())
	t.Cleanup(func() {
		cancel()
		running.Wait()
		ts.Close()
		content.Close()
	})
	return &harness{t: t, server: s, http: ts, content: content, project: project}
}

func (h *harness) contentPath(pageID string) string {
	h.t.Helper()
	_, _, shell := h.get("/p/" + pageID + "/")
	_, after, ok := strings.Cut(shell, `src="`+h.server.cfg.ContentBase())
	if !ok {
		h.t.Fatalf("the shell frames no page:\n%s", shell)
	}
	path, _, _ := strings.Cut(after, `"`)
	return path
}

func (h *harness) getContent(path string) (status int, header http.Header, body string) {
	h.t.Helper()
	resp, err := h.content.Client().Get(h.content.URL + path)
	if err != nil {
		h.t.Fatal(err)
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	if err != nil {
		h.t.Fatal(err)
	}
	return resp.StatusCode, resp.Header, string(data)
}

func (h *harness) do(method, path string, body, out any) int {
	h.t.Helper()
	return h.send(method, path, body, out, map[string]string{config.KeyHeader: h.server.key})
}

func (h *harness) browser(method, path string, body, out any) int {
	h.t.Helper()
	return h.send(method, path, body, out, map[string]string{"Sec-Fetch-Site": "same-origin"})
}

func (h *harness) send(method, path string, body, out any, headers map[string]string) int {
	h.t.Helper()
	var reader io.Reader
	if body != nil {
		data, err := json.Marshal(body)
		if err != nil {
			h.t.Fatal(err)
		}
		reader = bytes.NewReader(data)
	}
	req, err := http.NewRequestWithContext(context.Background(), method, h.http.URL+path, reader)
	if err != nil {
		h.t.Fatal(err)
	}
	req.Header.Set("X-Fusen", "1")
	for name, value := range headers {
		req.Header.Set(name, value)
	}
	resp, err := h.http.Client().Do(req)
	if err != nil {
		h.t.Fatal(err)
	}
	defer resp.Body.Close()
	if out != nil {
		err := json.NewDecoder(resp.Body).Decode(out)
		if err != nil {
			h.t.Fatalf("%s %s: decode: %v", method, path, err)
		}
	}
	return resp.StatusCode
}

func (h *harness) get(path string) (status int, header http.Header, body string) {
	h.t.Helper()
	resp, err := h.http.Client().Get(h.http.URL + path)
	if err != nil {
		h.t.Fatal(err)
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	if err != nil {
		h.t.Fatal(err)
	}
	return resp.StatusCode, resp.Header, string(data)
}

func (h *harness) write(name, content string) string {
	h.t.Helper()
	file := filepath.Join(h.project, name)
	err := os.MkdirAll(filepath.Dir(file), 0o755)
	if err != nil {
		h.t.Fatal(err)
	}
	err = os.WriteFile(file, []byte(content), 0o644)
	if err != nil {
		h.t.Fatal(err)
	}
	return file
}

func (h *harness) open(name, html string) string {
	h.t.Helper()
	file := h.write(name, html)
	var opened struct {
		Page struct{ ID string } `json:"page"`
	}
	status := h.do("POST", "/api/pages", map[string]string{"file": file, "cwd": h.project, "session": "s1"}, &opened)
	if status != http.StatusOK {
		h.t.Fatalf("open %s: status %d", name, status)
	}
	return opened.Page.ID
}

func TestServesTheShellAndThePageFromItsOwnOrigin(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	id := h.open("report.html", "<html><body><h1>RCA</h1></body><!-- </body> in a comment --></html>")
	status, header, shell := h.get("/p/" + id + "/")
	if status != http.StatusOK {
		t.Fatalf("status %d", status)
	}
	if !strings.Contains(shell, `src="/_fusen/app.js" data-fusen-page="`+id+`" data-fusen-api="/api/pages/`+id+`" data-fusen-role="owner"`) ||
		!strings.Contains(shell, `sandbox="`) || strings.Contains(shell, "<h1>RCA</h1>") {
		t.Errorf("shell:\n%s", shell)
	}
	if header.Get("X-Frame-Options") != "DENY" || !strings.Contains(header.Get("Content-Security-Policy"), "frame-ancestors 'none'") ||
		!strings.Contains(header.Get("Content-Security-Policy"), "frame-src "+h.server.cfg.ContentBase()) {
		t.Errorf("shell headers: %v", header)
	}

	path := h.contentPath(id)
	status, header, page := h.getContent(path)
	probe := `<script type="module" src="/_fusen/probe.js" data-fusen-probe="` + id + `"`
	if status != http.StatusOK || !strings.Contains(page, "<h1>RCA</h1>") || !strings.Contains(page, probe) ||
		!strings.Contains(page, `"></script></body> in a comment`) {
		t.Errorf("framed page: %d\n%s", status, page)
	}
	policy := header.Get("Content-Security-Policy")
	if policy != "frame-ancestors 'self' http://127.0.0.1:4747 http://localhost:4747 http://fusen.localhost:4747" {
		t.Errorf("framed page policy: %q", policy)
	}
	status, _, _ = h.getContent("/c/not-a-key/")
	if status != http.StatusNotFound {
		t.Errorf("a made-up key: %d", status)
	}
	status, _, _ = h.getContent("/_fusen/app.js")
	if status != http.StatusNotFound {
		t.Errorf("the content port should serve only the probe's scripts: %d", status)
	}
	status, _, js := h.getContent("/_fusen/probe.js")
	if status != http.StatusOK || !strings.Contains(js, "postMessage") {
		t.Errorf("probe: %d", status)
	}
	status, _, _ = h.get("/p/" + id + "/report.html")
	if status != http.StatusNotFound {
		t.Errorf("a page file on the owner's origin: %d", status)
	}
	status, _, _ = h.get("/p/" + id)
	if status != http.StatusOK {
		t.Errorf("/p/<id> should redirect to the page, got %d", status)
	}
	status, header, js = h.get("/_fusen/app.js")
	if status != http.StatusOK || !strings.HasPrefix(header.Get("Content-Type"), "text/javascript") || !strings.Contains(js, "render(") {
		t.Errorf("overlay module: %d %s", status, header.Get("Content-Type"))
	}
	status, _, _ = h.get("/_fusen/vendor/htm-preact.js")
	if status != http.StatusOK {
		t.Errorf("vendored preact: %d", status)
	}
	status, _, _ = h.get("/_fusen/../go.mod")
	if status == http.StatusOK {
		t.Error("module route escaped its folder")
	}
}

func TestSiblingFilesStayInsideThePageFolder(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	id := h.open("site/index.html", "<p>hi</p>")
	for name, content := range map[string]string{"site/style.css": "p{}", "site/.env": "SECRET=1", "outside.txt": "nope"} {
		h.write(name, content)
	}
	err := os.Symlink(filepath.Join(h.project, "outside.txt"), filepath.Join(h.project, "site", "link.txt"))
	if err != nil {
		t.Fatal(err)
	}
	base := strings.TrimSuffix(h.contentPath(id), "/")
	status, header, body := h.getContent(base + "/style.css")
	if status != http.StatusOK || body != "p{}" || header.Get("Content-Type") != "text/css; charset=utf-8" {
		t.Errorf("style.css: %d %q %s", status, body, header.Get("Content-Type"))
	}
	for _, path := range []string{"/.env", "/..%2Foutside.txt", "/%2e%2e/outside.txt", "/link.txt", "/missing.png"} {
		missing, _, missingBody := h.getContent(base + path)
		if missing != http.StatusNotFound {
			t.Errorf("%s: status %d body %q", path, missing, missingBody)
		}
	}
	status, _, _ = h.get("/p/" + id + "/style.css")
	if status != http.StatusNotFound {
		t.Errorf("a sibling file on the owner's origin: %d", status)
	}
	resp, err := h.content.Client().Post(h.content.URL+base+"/style.css", "text/plain", strings.NewReader("x"))
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusMethodNotAllowed {
		t.Errorf("a write to the content port: %d", resp.StatusCode)
	}
}

func TestAPageCanFrameAFileFromItsFolder(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	id := h.open("site/index.html", `<iframe src="inner.html"></iframe>`)
	h.write("site/inner.html", "<p>inner</p>")
	base := strings.TrimSuffix(h.contentPath(id), "/")

	status, header, body := h.getContent(base + "/inner.html")

	if status != http.StatusOK || body != "<p>inner</p>" {
		t.Errorf("inner.html, served as it is with no probe: %d %q", status, body)
	}
	policy := header.Get("Content-Security-Policy")
	if !strings.HasPrefix(policy, "frame-ancestors 'self' ") {
		t.Errorf("the page, on the content address, must be allowed to frame it: %q", policy)
	}
}

func TestRefusesForeignHostsAndUnmarkedWrites(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	req, err := http.NewRequestWithContext(context.Background(), http.MethodGet, h.http.URL+"/health", http.NoBody)
	if err != nil {
		t.Fatal(err)
	}
	req.Host = "evil.example"
	resp, err := h.http.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Errorf("foreign host: %d", resp.StatusCode)
	}
	post, err := h.http.Client().Post(h.http.URL+"/api/pages", "application/json", strings.NewReader("{}"))
	if err != nil {
		t.Fatal(err)
	}
	post.Body.Close()
	if post.StatusCode != http.StatusForbidden {
		t.Errorf("write without x-fusen: %d", post.StatusCode)
	}
}

func TestBrowsersCantDoWhatOnlyTheCLIMay(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	id := h.open("report.html", "<p>hi</p>")
	var opened struct {
		Comment struct{ ID string } `json:"comment"`
	}
	h.browser("POST", "/api/pages/"+id+"/comments", map[string]any{"body": "look"}, &opened)
	secret := filepath.Join(h.project, ".env")
	err := os.WriteFile(secret, []byte("KEY=1"), 0o600)
	if err != nil {
		t.Fatal(err)
	}
	for _, request := range []struct{ method, path string }{
		{"POST", "/api/pages"},
		{"POST", "/api/comments/" + opened.Comment.ID + "/reply"},
		{"GET", "/api/pending?session=s1"},
		{"GET", "/api/wait?session=s1&timeout=1"},
		{"POST", "/api/stop"},
	} {
		body := map[string]string{"file": secret, "body": "fake agent answer"}
		status := h.browser(request.method, request.path, body, nil)
		if status != http.StatusForbidden {
			t.Errorf("%s %s without the key: %d", request.method, request.path, status)
		}
	}
	status := h.send("GET", "/api/pending?session=s1", nil, nil, map[string]string{config.KeyHeader: "wrong"})
	if status != http.StatusForbidden {
		t.Errorf("pending with a wrong key: %d", status)
	}
	for name, value := range map[string]string{
		"Origin":         "http://127.0.0.1:9999",
		"Sec-Fetch-Site": "same-site",
	} {
		forged := h.send("GET", "/api/overview", nil, nil, map[string]string{name: value})
		if forged != http.StatusForbidden {
			t.Errorf("%s: %s reached the API: %d", name, value, forged)
		}
	}
	status = h.browser("GET", "/api/overview", nil, nil)
	if status != http.StatusOK {
		t.Errorf("fusen's own page lost the API: %d", status)
	}
}

func TestOpenRejectsMissingAndRelativeFiles(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	for _, file := range []string{"", "relative.html", filepath.Join(h.project, "missing.html"), h.project} {
		status := h.do("POST", "/api/pages", map[string]string{"file": file}, nil)
		if status != http.StatusBadRequest {
			t.Errorf("open %q: status %d", file, status)
		}
	}
}

func TestDownloadIsThePackedCopyUnderASafeName(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	h.write("style.css", "p{color:red}")
	name := `my "odd" ü report.html`
	id := h.open(name, `<!doctype html><title>Plain</title><link rel="stylesheet" href="style.css"><p>héllo</p>`)
	var prepared struct{ Checksum, File string }
	status := h.browser("POST", "/api/pages/"+id+"/publish/preview", nil, &prepared)
	if status != http.StatusOK || prepared.File != name {
		t.Fatalf("preview: %d %+v", status, prepared)
	}
	status, header, body := h.get("/api/pages/" + id + "/download?checksum=" + url.QueryEscape(prepared.Checksum))
	if status != http.StatusOK || !strings.Contains(body, `href="data:text/css;base64,cHtjb2xvcjpyZWR9"`) ||
		!strings.Contains(body, "<p>héllo</p>") {
		t.Fatalf("download: %d %q", status, body)
	}
	want := `attachment; filename="my _odd_ _ report.html"; filename*=UTF-8''my%20%22odd%22%20%C3%BC%20report.html`
	got := header.Get("Content-Disposition")
	if got != want {
		t.Errorf("disposition\n got %s\nwant %s", got, want)
	}
	h.write(name, "<p>changed after the preview</p>")
	status, _, body = h.get("/api/pages/" + id + "/download?checksum=" + url.QueryEscape(prepared.Checksum))
	if status != http.StatusConflict || !strings.Contains(body, `"code":"stale"`) {
		t.Errorf("a copy the panel didn't check: %d %s", status, body)
	}
	status, _, _ = h.get("/api/pages/p_nope/download")
	if status != http.StatusNotFound {
		t.Errorf("missing page: %d", status)
	}
}

func TestOverviewHomeAndFavicon(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	older := h.open("older.html", "<p>1</p>")
	newer := h.open("newer.html", "<p>2</p>")
	h.do("POST", "/api/pages/"+newer+"/comments", map[string]any{"body": "look"}, nil)

	var overview struct {
		Pages []PageSummary `json:"pages"`
	}
	h.do("GET", "/api/overview", nil, &overview)
	if len(overview.Pages) != 2 || overview.Pages[0].ID != newer || overview.Pages[1].ID != older {
		t.Fatalf("overview order: %+v", overview.Pages)
	}
	first := overview.Pages[0]
	if first.Open != 1 || first.URL != "/p/"+newer+"/" || first.Agent.State != "offline" {
		t.Errorf("summary: %+v", first)
	}
	status, header, home := h.get("/")
	if status != http.StatusOK || !strings.Contains(home, `src="/_fusen/home.js"`) || !strings.Contains(home, `rel="icon" href="/favicon.svg"`) {
		t.Errorf("home: %d %s", status, home)
	}
	policy := header.Get("Content-Security-Policy")
	if !strings.Contains(policy, "frame-src 'none'") {
		t.Errorf("the home page frames nothing: %s", policy)
	}
	status, _, script := h.get("/_fusen/home.js")
	if status != http.StatusOK || !strings.Contains(script, "PagesPalette") {
		t.Errorf("home.js: %d", status)
	}
	status, header, svg := h.get("/favicon.svg")
	if status != http.StatusOK || header.Get("Content-Type") != "image/svg+xml" || !strings.Contains(svg, "<svg") {
		t.Errorf("favicon: %d", status)
	}
}

func TestOverviewSaysWhatThePagesListNeeds(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	quiet := h.open("quiet.html", "<p>1</p>")
	busy := h.open("busy.html", "<p>2</p>")
	var mine, answer struct{ Comment store.Comment }
	h.do("POST", "/api/pages/"+busy+"/comments", map[string]any{"body": "look"}, &mine)
	h.do("POST", "/api/comments/"+mine.Comment.ID+"/reply?session=s1", map[string]string{"body": "done"}, &answer)

	var overview struct {
		Pages []PageSummary `json:"pages"`
	}
	h.do("GET", "/api/overview", nil, &overview)
	byID := map[string]PageSummary{}
	for _, item := range overview.Pages {
		byID[item.ID] = item
	}
	written := byID[busy]
	if written.Folder != h.project || written.Live == nil || len(written.Live) != 0 {
		t.Errorf("folder and links: %+v", written)
	}
	if len(written.Heard) != 1 || written.Heard[0].ID != mine.Comment.ID || !written.Heard[0].At.Equal(answer.Comment.CreatedAt.Time) {
		t.Errorf("the agent's answer is what the owner heard: %+v", written.Heard)
	}
	if written.ActiveAt.Before(answer.Comment.CreatedAt.Time) {
		t.Errorf("a page is active when it is written in: %v, answer at %v", written.ActiveAt, answer.Comment.CreatedAt)
	}
	untouched := byID[quiet]
	if untouched.Heard == nil || len(untouched.Heard) != 0 || untouched.ActiveAt.IsZero() {
		t.Errorf("a page nobody wrote in: %+v", untouched)
	}
}

func TestTheOwnerOpensFusenAtFusenLocalhost(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	for _, host := range []string{"fusen.localhost:4747"} {
		req := httptest.NewRequest(http.MethodGet, "/api/overview", http.NoBody)
		req.Host = host
		req.RemoteAddr = "127.0.0.1:50000"
		req.Header.Set("Origin", "http://"+host)
		got := httptest.NewRecorder()
		h.server.ownerHandler().ServeHTTP(got, req)
		if got.Code != http.StatusOK {
			t.Errorf("%s: %d %s", host, got.Code, got.Body)
		}
	}
	for _, remote := range []string{"192.168.1.20:50000", "10.0.0.5:50000", "[fe80::1]:50000"} {
		for _, path := range []string{"/", "/api/overview", "/health"} {
			req := httptest.NewRequest(http.MethodGet, path, http.NoBody)
			req.Host = "fusen.localhost"
			req.RemoteAddr = remote
			got := httptest.NewRecorder()
			h.server.ownerHandler().ServeHTTP(got, req)
			if got.Code != http.StatusForbidden {
				t.Errorf("%s from %s, another machine: %d", path, remote, got.Code)
			}
		}
	}
	id := h.open("plan.html", "<p>x</p>")
	for host, content := range map[string]string{
		"fusen.localhost:4747": "http://fusen.localhost:4749",
		"127.0.0.1:4747":       "http://127.0.0.1:4749",
	} {
		req := httptest.NewRequest(http.MethodGet, "/p/"+id+"/", http.NoBody)
		req.Host = host
		req.RemoteAddr = "127.0.0.1:50000"
		got := httptest.NewRecorder()
		h.server.ownerHandler().ServeHTTP(got, req)
		framed := strings.Contains(got.Body.String(), `src="`+content+`/c/`)
		policy := got.Header().Get("Content-Security-Policy")
		if got.Code != http.StatusOK || !framed || !strings.Contains(policy, "frame-src "+content+";") {
			t.Errorf("a shell at %s frames its page from %s, one site with it: %d %s", host, content, got.Code, policy)
		}
	}
	if !slices.Contains(h.server.ownerOrigins(), "http://fusen.localhost:4747") {
		t.Errorf("pages can't be framed at fusen.localhost: %v", h.server.ownerOrigins())
	}
}

func TestLinksOpenAtFusenLocalhost(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	id := h.open("plan.html", "<p>x</p>")
	var opened struct{ URL string }
	h.do("POST", "/api/pages", map[string]string{"file": filepath.Join(h.project, "plan.html")}, &opened)
	if opened.URL != "http://fusen.localhost:4747/p/"+id+"/" {
		t.Errorf("open gave %q", opened.URL)
	}
}

func TestHomeShortened(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	cases := map[string]string{
		home:                                   "~",
		filepath.Join(home, "work", "hr"):      filepath.Join("~", "work", "hr"),
		home + "2":                             home + "2",
		filepath.Dir(home):                     filepath.Dir(home),
		filepath.Join(home, "..", "elsewhere"): filepath.Join(filepath.Dir(home), "elsewhere"),
	}
	for folder, want := range cases {
		got := homeShortened(folder)
		if got != want {
			t.Errorf("homeShortened(%q) = %q, want %q", folder, got, want)
		}
	}
}

func TestARemovedPageSaysSo(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	id := h.open("gone.html", "<p>1</p>")
	status := h.browser("DELETE", "/api/pages/"+id, nil, nil)
	if status != http.StatusOK {
		t.Fatalf("remove: %d", status)
	}
	status, header, body := h.get("/p/" + id + "/")
	if status != http.StatusNotFound || !strings.HasPrefix(header.Get("Content-Type"), "text/html") ||
		!strings.Contains(body, "isn’t in fusen") || !strings.Contains(body, `href="/"`) {
		t.Errorf("the removed page's tab: %d %s %s", status, header.Get("Content-Type"), body)
	}
}

func TestUnknownIDsAreMisses(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	var answer map[string]string
	status := h.do("POST", "/api/comments/constructor/reply?session=s1", map[string]string{"body": "hi"}, &answer)
	if status != http.StatusNotFound || !strings.Contains(answer["error"], "No such comment") {
		t.Errorf("reply to unknown: %d %v", status, answer)
	}
	status = h.do("GET", "/api/pages/constructor", nil, nil)
	if status != http.StatusNotFound {
		t.Errorf("unknown page: %d", status)
	}
}

func TestPresenceShowsOnThePage(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	id := h.open("presence.html", "<p>x</p>")
	view := func() agentView {
		var page pageView
		h.do("GET", "/api/pages/"+id, nil, &page)
		return page.Agent
	}
	got := view()
	if got.State != "offline" || got.Name != "" {
		t.Fatalf("before listening: %+v", got)
	}
	done := make(chan int, 1)
	go func() {
		done <- h.do("GET", "/api/wait?session=s1&agent=claude&timeout=30", nil, nil)
	}()
	for deadline := time.Now().Add(3 * time.Second); view().State != "listening"; time.Sleep(10 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatal("never listening")
		}
	}
	got = view()
	if got.Name != "claude" || got.Label != "Claude Code" {
		t.Errorf("listening view: %+v", got)
	}
	h.do("POST", "/api/pages/"+id+"/comments", map[string]any{"body": "tighten this", "ask": true}, nil)
	status := <-done
	if status != http.StatusOK {
		t.Fatalf("wait: %d", status)
	}
	got = view()
	if got.State != "working" {
		t.Errorf("after handing over: %+v", got)
	}
}

func TestTabsHearAboutCommentsAndFileChanges(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	id := h.open("live.html", "<p>v1</p>")
	opened := openTab(t, h.http.Client(), h.http.URL+"/api/pages/"+id+"/socket")

	h.do("POST", "/api/pages/"+id+"/comments", map[string]any{"body": "hi"}, nil)
	opened.hears(eventThreads)
	time.Sleep(10 * time.Millisecond)
	h.write("live.html", "<p>v2, longer</p>")
	opened.hears(eventReload)
	viewers := h.server.hub.viewers(id)
	if viewers != 1 {
		t.Errorf("viewers = %d", viewers)
	}
	h.write("live.html", "<p>v3, longer still</p>")
	again := h.open("live.html", "<p>v3, longer still</p>")
	if again != id {
		t.Fatalf("opening the file again made another page: %s, not %s", again, id)
	}
	name := opened.next().Event
	if name == eventThreads {
		name = opened.next().Event
	}
	if name != eventReload {
		t.Fatalf("after an edit and opening again got %q", name)
	}
}

func TestTabsHearWhenAFileThePageUsesChanges(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	h.write("parts/style.css", "p { color: red }")
	id := h.open("styled.html", `<link rel="stylesheet" href="parts/style.css"><img src="chart.png"><p>v1</p>`)
	base := h.contentPath(id)
	opened := openTab(t, h.http.Client(), h.http.URL+"/api/pages/"+id+"/socket")

	status, _, _ := h.getContent(base + "parts/style.css")
	if status != http.StatusOK {
		t.Fatalf("the stylesheet: status %d", status)
	}
	status, _, _ = h.getContent(base + "chart.png")
	if status != http.StatusNotFound {
		t.Fatalf("the chart that isn't there yet: status %d", status)
	}
	h.write("parts/style.css", "p { color: darkred }")
	opened.hears(eventReload)
	h.write("chart.png", "a chart")
	opened.hears(eventReload)
}

func TestStopEndsServeAndTellsOpenTabsWhy(t *testing.T) {
	t.Parallel()
	for name, test := range map[string]struct {
		body string
		code int
	}{
		"for good":                        {"", socketStopped},
		"for good, said so":               {`{"updating": false}`, socketStopped},
		"to come back as another version": {`{"updating": true}`, socketUpdating},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			testStop(t, test.body, test.code)
		})
	}
}

func listenOnAnyPort(t *testing.T) net.Listener {
	t.Helper()
	listener, err := (&net.ListenConfig{}).Listen(t.Context(), "tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	return listener
}

type closeTeller struct {
	net.Listener

	isClosed atomic.Bool
}

func (l *closeTeller) Close() error {
	err := l.Listener.Close()
	l.isClosed.Store(true)
	return err
}

func TestAServerStoppedAsItStartsHasLetGoOfItsPorts(t *testing.T) {
	t.Parallel()
	stopped, stop := context.WithCancel(t.Context())
	stop()
	for range 100 {
		s, err := New(Options{Config: config.Config{Home: t.TempDir()}, Version: "test", Logger: quietLogger()})
		if err != nil {
			t.Fatal(err)
		}
		owner := &closeTeller{Listener: listenOnAnyPort(t)}
		content := &closeTeller{Listener: listenOnAnyPort(t)}

		err = s.Serve(stopped, owner, content)

		if err != nil || !owner.isClosed.Load() || !content.isClosed.Load() {
			t.Fatalf("closed %v and %v, %v", owner.isClosed.Load(), content.isClosed.Load(), err)
		}
	}
}

func testStop(t *testing.T, body string, code int) {
	t.Helper()
	home := t.TempDir()
	s, err := New(Options{Config: config.Config{Port: 4747, GuestPort: 0, ContentPort: 4749, Home: home}, Version: "test", Logger: quietLogger()})
	if err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(home, "plan.html")
	err = os.WriteFile(file, []byte("<p>x</p>"), 0o600)
	if err != nil {
		t.Fatal(err)
	}
	owner, content := listenOnAnyPort(t), listenOnAnyPort(t)
	served := make(chan error, 1)
	go func() { served <- s.Serve(t.Context(), owner, content) }()
	base := "http://" + owner.Addr().String()
	post := func(path, body string, out any) {
		req, reqErr := http.NewRequestWithContext(t.Context(), http.MethodPost, base+path, strings.NewReader(body))
		if reqErr != nil {
			t.Fatal(reqErr)
		}
		req.Header.Set("X-Fusen", "1")
		req.Header.Set(config.KeyHeader, s.key)
		resp, reqErr := http.DefaultClient.Do(req)
		if reqErr != nil {
			t.Fatal(reqErr)
		}
		defer func() { _ = resp.Body.Close() }()
		reqErr = json.NewDecoder(resp.Body).Decode(out)
		if reqErr != nil || resp.StatusCode != http.StatusOK {
			t.Fatalf("%s: %d, %v", path, resp.StatusCode, reqErr)
		}
	}
	var opened struct {
		Page struct {
			ID string `json:"id"`
		} `json:"page"`
	}
	post("/api/pages", `{"file": `+strconv.Quote(file)+`, "session": "s1", "cwd": `+strconv.Quote(home)+`}`, &opened)
	socket := base + "/api/pages/" + opened.Page.ID + "/socket"
	open, err := dialTab(t, http.DefaultClient, socket, ownOrigin(t, socket))
	if err != nil {
		t.Fatal(err)
	}
	open.next()

	post("/api/stop", body, &struct{}{})

	got, _ := closeOf(t, open)
	if got != code {
		t.Errorf("the open tab was closed with %d, want %d", got, code)
	}
	select {
	case err := <-served:
		if err != nil {
			t.Errorf("Serve ended with %v", err)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("Serve did not end after stop")
	}
}

func TestPrivateQuestionsStayWithTheOwnerUntilMadePublic(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	id := h.open("plan.html", "<p>x</p>")
	comments := "/api/pages/" + id + "/comments"
	status := h.do("POST", comments, map[string]any{"body": "note", "private": true}, nil)
	if status != http.StatusBadRequest {
		t.Errorf("a private comment that asks nobody: %d", status)
	}
	var note, ask struct{ Comment store.Comment }
	h.do("POST", comments, map[string]any{"body": "for everyone"}, &note)
	h.do("POST", comments, map[string]any{"body": "between us", "ask": true, "private": true}, &ask)
	if note.Comment.Status != store.CommentPosted || note.Comment.IsAsk() {
		t.Errorf("a plain comment: %+v", note.Comment)
	}
	if ask.Comment.Status != store.CommentSent || !ask.Comment.Private {
		t.Errorf("a private question: %+v", ask.Comment)
	}
	var answer struct{ Comment store.Comment }
	h.do("POST", "/api/comments/"+ask.Comment.ID+"/reply?session=s1", map[string]string{"body": "here"}, &answer)
	if !answer.Comment.Private || answer.Comment.AskID != ask.Comment.ID {
		t.Errorf("the agent's answer: %+v", answer.Comment)
	}
	shared := func() []string {
		var ids []string
		for _, thread := range h.server.sharedThreads(id, false) {
			ids = append(ids, thread.ID)
			for _, reply := range thread.Replies {
				ids = append(ids, reply.ID)
			}
		}
		return ids
	}
	seen := shared()
	if !slices.Equal(seen, []string{note.Comment.ID}) {
		t.Errorf("guests see %v, want only the plain comment", seen)
	}
	status = h.do("POST", "/api/pages/"+id+"/comments/"+answer.Comment.ID+"/public", struct{}{}, nil)
	if status != http.StatusOK {
		t.Fatalf("make public: %d", status)
	}
	seen = shared()
	if !slices.Equal(seen, []string{note.Comment.ID, ask.Comment.ID, answer.Comment.ID}) {
		t.Errorf("after making it public guests see %v", seen)
	}

	h.do("POST", "/api/pages/"+id+"/comments/"+note.Comment.ID+"/resolve", struct{}{}, nil)
	var reopened struct{ Comment store.Comment }
	status = h.do("POST", "/api/pages/"+id+"/comments/"+note.Comment.ID+"/reopen", struct{}{}, &reopened)
	if status != http.StatusOK || reopened.Comment.Status != store.CommentPosted {
		t.Errorf("reopen: %d %+v", status, reopened.Comment)
	}
}

func TestOnlyTheSessionThatOpenedAPageRepliesOnIt(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	id := h.open("plan.html", "<p>x</p>")
	var ask struct{ Comment store.Comment }
	h.do("POST", "/api/pages/"+id+"/comments", map[string]any{"body": "question", "ask": true}, &ask)
	reply := "/api/comments/" + ask.Comment.ID + "/reply"
	replies := func() int {
		var view struct{ Threads []store.Thread }
		h.do("GET", "/api/pages/"+id, nil, &view)
		return len(view.Threads[0].Replies)
	}

	var refused struct{ Error string }
	status := h.do("POST", reply+"?session=s2", map[string]string{"body": "mine"}, &refused)
	if status != http.StatusForbidden || refused.Error != errReplyFromOtherSession.Error() || replies() != 0 {
		t.Errorf("another session: %d %q, %d replies", status, refused.Error, replies())
	}
	refused.Error = ""
	status = h.do("POST", reply, map[string]string{"body": "mine"}, &refused)
	if status != http.StatusBadRequest || refused.Error != errReplyWithoutSession.Error() || replies() != 0 {
		t.Errorf("no session: %d %q, %d replies", status, refused.Error, replies())
	}
	status = h.do("POST", reply+"?session=s1", map[string]string{"body": "mine"}, nil)
	if status != http.StatusOK || replies() != 1 {
		t.Errorf("the owning session: %d, %d replies", status, replies())
	}
}

func TestNoSessionRepliesOnAPageThatHasNone(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	var opened struct {
		Page struct{ ID string } `json:"page"`
	}
	file := h.write("loose.html", "<p>x</p>")
	h.do("POST", "/api/pages", map[string]string{"file": file, "cwd": h.project}, &opened)
	var ask struct{ Comment store.Comment }
	h.do("POST", "/api/pages/"+opened.Page.ID+"/comments", map[string]any{"body": "question", "ask": true}, &ask)

	var refused struct{ Error string }
	status := h.do("POST", "/api/comments/"+ask.Comment.ID+"/reply?session=s1", map[string]string{"body": "mine"}, &refused)
	if status != http.StatusForbidden || refused.Error != errReplyFromOtherSession.Error() {
		t.Errorf("a page nobody owns: %d %q", status, refused.Error)
	}
}

func TestTheAgentRepliesToADeletedCommentAndLearnsItIsGone(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	id := h.open("plan.html", "<p>x</p>")
	var ask struct{ Comment store.Comment }
	h.do("POST", "/api/pages/"+id+"/comments", map[string]any{"body": "question", "ask": true}, &ask)
	status := h.do("DELETE", "/api/pages/"+id+"/comments/"+ask.Comment.ID, nil, nil)
	if status != http.StatusOK {
		t.Fatalf("deleting a question the agent has: %d", status)
	}
	var refused struct{ Error string }
	status = h.do("POST", "/api/comments/"+ask.Comment.ID+"/reply?session=s1", map[string]string{"body": "late"}, &refused)
	want := "No such comment. It may have been deleted on the page, so there's nothing to reply to."
	if status != http.StatusNotFound || refused.Error != want {
		t.Errorf("reply to a deleted comment: %d %q", status, refused.Error)
	}
}

func TestACommentActedOnThroughAnotherPagesUrlIsNotFoundAndUntouched(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	mine := h.open("mine.html", "<p>x</p>")
	other := h.open("other.html", "<p>y</p>")
	var posted struct{ Comment store.Comment }
	h.do("POST", "/api/pages/"+mine+"/comments", map[string]any{"body": "note", "ask": true, "private": true}, &posted)
	var missing struct{ Error string }
	status := h.do("DELETE", "/api/pages/"+other+"/comments/c_missing", nil, &missing)
	if status != http.StatusNotFound {
		t.Fatalf("delete a comment that does not exist: %d", status)
	}
	base := "/api/pages/" + other + "/comments/" + posted.Comment.ID
	for _, call := range []struct{ method, path string }{
		{"POST", base + "/resolve"}, {"POST", base + "/reopen"}, {"POST", base + "/public"}, {"DELETE", base},
	} {
		var refused struct{ Error string }
		status = h.do(call.method, call.path, nil, &refused)
		if status != http.StatusNotFound || refused.Error != missing.Error {
			t.Errorf("%s %s: %d %q, want 404 %q", call.method, call.path, status, refused.Error, missing.Error)
		}
	}
	got, ok := h.server.store.Comment(posted.Comment.ID)
	if !ok || got.Status != posted.Comment.Status || !got.Private {
		t.Errorf("comment after the refused calls: %+v (found %v), was %+v", got, ok, posted.Comment)
	}
}

const hostileName = `"><img src=x onerror=alert(1)>`

func TestAHostileFileNameStaysTextForTheOwner(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	id := h.open(hostileName+".html", "<p>x</p>")
	for path, kind := range map[string]string{
		"/p/" + id + "/":          "text/html",
		"/":                       "text/html",
		"/api/overview":           "application/json",
		"/api/pages/" + id:        "application/json",
		"/p/" + hostileName + "/": "text/html",
	} {
		status, header, body := h.get(path)
		if status == http.StatusInternalServerError || !strings.HasPrefix(header.Get("Content-Type"), kind) ||
			header.Get("X-Content-Type-Options") != "nosniff" {
			t.Errorf("%s: %d %q %q", path, status, header.Get("Content-Type"), header.Get("X-Content-Type-Options"))
		}
		if strings.Contains(body, "<img") {
			t.Errorf("%s carries the file's name as markup:\n%s", path, body)
		}
	}
	_, _, shell := h.get("/p/" + id + "/")
	if !strings.Contains(shell, "<title>&#34;&gt;&lt;img src=x onerror=alert(1)&gt;.html · fusen</title>") {
		t.Errorf("the shell lost the page's name:\n%s", shell)
	}
	_, header, _ := h.getContent(h.contentPath(id))
	if header.Get("X-Content-Type-Options") != "nosniff" {
		t.Errorf("the page's port lets browsers guess types: %q", header.Get("X-Content-Type-Options"))
	}
}
