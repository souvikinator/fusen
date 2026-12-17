package cli

import (
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"golang.org/x/oauth2"

	"github.com/souvikinator/fusen/internal/cloudflare"
	"github.com/souvikinator/fusen/internal/login"
)

type fakeWorker struct {
	mu      sync.Mutex
	deleted []string
}

func (f *fakeWorker) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if r.Method == http.MethodDelete {
		f.deleted = append(f.deleted, strings.TrimPrefix(r.URL.Path, "/_owner/pages/"))
	}
	_, _ = io.WriteString(w, "{}")
}

func (f *fakeWorker) deletions() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.deleted)
}

func publishToWorker(t *testing.T, w *world) *fakeWorker {
	t.Helper()
	worker := &fakeWorker{}
	srv := httptest.NewServer(worker)
	t.Cleanup(srv.Close)
	conn := cloudflare.Connection{Name: "fusen", URL: srv.URL, Secret: "s3cret"}
	err := cloudflare.Save(w.cfg.CloudflareFile(), &conn)
	if err != nil {
		t.Fatal(err)
	}
	pageID := w.openPage("plan.html", "<h1>Plan</h1>", "--title", "Plan")
	var preview struct {
		Checksum string `json:"checksum"`
	}
	w.api("POST", "/api/pages/"+pageID+"/publish/preview", nil, &preview)
	w.api("POST", "/api/pages/"+pageID+"/publish", map[string]any{"checksum": preview.Checksum, "to": []string{"cloudflare"}}, nil)
	return worker
}

func TestDisconnectAsksAboutLinksThatStillWork(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	worker := publishToWorker(t, w)

	asked := w.run("", "disconnect", "cloudflare")
	if asked.code == 0 || !strings.Contains(asked.out, "1 link still works") || !strings.Contains(asked.out, "Plan") ||
		!strings.Contains(asked.out, "--turn-off") || !strings.Contains(asked.out, "--keep") {
		t.Fatalf("disconnecting with a link that works: %+v", asked)
	}
	_, err := cloudflare.Load(w.cfg.CloudflareFile())
	if err != nil || worker.deletions() != 0 {
		t.Fatalf("asking changed something: %v, %d deleted", err, worker.deletions())
	}
	both := w.run("", "disconnect", "cloudflare", "--turn-off", "--keep")
	if both.code == 0 {
		t.Errorf("both at once: %+v", both)
	}

	done := w.run("", "disconnect", "cloudflare", "--turn-off")
	if done.code != 0 || !strings.Contains(done.out, "Turned off 1 link.") || worker.deletions() != 1 {
		t.Fatalf("turning off, then disconnecting: %+v, %d deleted", done, worker.deletions())
	}
	_, err = cloudflare.Load(w.cfg.CloudflareFile())
	if !errors.Is(err, cloudflare.ErrNotConnected) {
		t.Errorf("still connected: %v", err)
	}
}

func TestDisconnectCanLeaveLinksWorking(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	worker := publishToWorker(t, w)

	kept := w.run("", "disconnect", "cloudflare", "--keep")
	if kept.code != 0 || !strings.Contains(kept.out, "Its 1 link keeps working") || worker.deletions() != 0 {
		t.Fatalf("keeping the links: %+v, %d deleted", kept, worker.deletions())
	}
	_, err := cloudflare.Load(w.cfg.CloudflareFile())
	if !errors.Is(err, cloudflare.ErrNotConnected) {
		t.Errorf("still connected: %v", err)
	}
}

func TestConnectKeepsTheWorkerItHas(t *testing.T) {
	t.Parallel()
	file := filepath.Join(t.TempDir(), "cloudflare.json")

	fresh, err := workerToDeploy(file, "")
	if err != nil || fresh.Name != "" || fresh.Secret == "" {
		t.Fatalf("a first connect: %+v %v", fresh, err)
	}
	named, err := workerToDeploy(file, "reviews")
	if err != nil || named.Name != "reviews" {
		t.Fatalf("a first connect with a name: %+v %v", named, err)
	}
	_, err = workerToDeploy(file, "Not A Name")
	if !errors.Is(err, errWorkerName) {
		t.Errorf("a name Cloudflare wouldn't take: %v", err)
	}

	saved := cloudflare.Connection{Name: "reviews", URL: "https://reviews.me.workers.dev", Secret: "s3cret"}
	err = cloudflare.Save(file, &saved)
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"", "reviews"} {
		again, againErr := workerToDeploy(file, name)
		if againErr != nil || again != saved {
			t.Errorf("connecting again as %q: %+v %v", name, again, againErr)
		}
	}
	_, err = workerToDeploy(file, "fusen")
	if !errors.Is(err, errOtherWorker) {
		t.Errorf("connecting another Worker while one is connected: %v", err)
	}
}

func TestDisconnectWithNothingConnected(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	got := w.run("", "disconnect", "cloudflare")
	if got.code != 0 || !strings.Contains(got.out, "isn't connected") || strings.Contains(got.out, "fusen connect") {
		t.Errorf("disconnecting with nothing connected: %+v", got)
	}
}

func loginsOf(w *world) *login.Logins {
	return login.New(w.cfg, map[string]string{"cloudflare": "c1", "gist": "c2"}, w.getenv)
}

func keepTokens(t *testing.T, logins *login.Logins) {
	t.Helper()
	err := logins.Store.Save(login.Cloudflare, "c1", &oauth2.Token{AccessToken: "cf"})
	if err != nil {
		t.Fatal(err)
	}
	err = logins.Store.Save(login.GitHub, "c2", &oauth2.Token{AccessToken: "gh"})
	if err != nil {
		t.Fatal(err)
	}
}

func TestDisconnectNamesTheDashboardAndForgetsTheLogin(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	conn := cloudflare.Connection{
		Name: "fusen", URL: "https://fusen.me.workers.dev", Secret: "s",
		AccountID: "a1", AccountName: "Home Account",
	}
	err := cloudflare.Save(w.cfg.CloudflareFile(), &conn)
	if err != nil {
		t.Fatal(err)
	}
	logins := loginsOf(w)
	keepTokens(t, logins)
	got := w.run("", "disconnect", "cloudflare")
	want := "The Worker stays in Home Account until you delete it from its settings: " +
		"https://dash.cloudflare.com/a1/workers/services/view/fusen/production"
	if got.code != 0 || !strings.Contains(got.out, want) || !strings.Contains(got.out, "Cloudflare login") {
		t.Errorf("disconnect: %+v", got)
	}
	cloudflareIn, err := logins.Connected(login.Cloudflare)
	if err != nil || cloudflareIn {
		t.Errorf("the Cloudflare login should be forgotten: %v %v", cloudflareIn, err)
	}
	githubIn, err := logins.Connected(login.GitHub)
	if err != nil || !githubIn {
		t.Errorf("the GitHub login is not Cloudflare's to forget: %v %v", githubIn, err)
	}
}

func TestDisconnectGistForgetsTheGitHubToken(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	logins := loginsOf(w)
	keepTokens(t, logins)
	got := w.run("", "disconnect", "gist")
	if got.code != 0 || !strings.Contains(got.out, "Forgot the GitHub login") || !strings.Contains(got.out, githubApps) {
		t.Errorf("disconnect gist: %+v", got)
	}
	githubIn, err := logins.Connected(login.GitHub)
	if err != nil || githubIn {
		t.Errorf("the GitHub token should be forgotten: %v %v", githubIn, err)
	}
	cloudflareIn, err := logins.Connected(login.Cloudflare)
	if err != nil || !cloudflareIn {
		t.Errorf("the Cloudflare token stays: %v %v", cloudflareIn, err)
	}
	again := w.run("", "disconnect", "gist")
	if again.code != 0 {
		t.Errorf("forgetting what isn't kept is fine: %+v", again)
	}
}
