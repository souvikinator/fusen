package cloudflare

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/souvikinator/fusen/internal/store"
	"github.com/souvikinator/fusen/internal/token"
	"github.com/souvikinator/fusen/web"
)

func TestConnectionIsSavedForTheOwnerOnly(t *testing.T) {
	t.Parallel()
	file := filepath.Join(t.TempDir(), "home", "cloudflare.json")
	_, err := Load(file)
	if !errors.Is(err, ErrNotConnected) {
		t.Fatalf("before connecting: %v", err)
	}
	conn := Connection{Name: "fusen", URL: "https://fusen.me.workers.dev", Secret: token.New()}
	err = Save(file, &conn)
	if err != nil {
		t.Fatal(err)
	}
	for _, saved := range []string{file, secretFile(file)} {
		var info fs.FileInfo
		info, err = os.Stat(saved)
		if err != nil || info.Mode().Perm() != 0o600 {
			t.Fatalf("%s: only its owner may read it: %v %v", saved, info, err)
		}
	}
	raw, err := os.ReadFile(file)
	if err != nil || strings.Contains(string(raw), conn.Secret) {
		t.Errorf("the secret is in %s, not only in its own file: %s %v", file, raw, err)
	}
	loaded, err := Load(file)
	if err != nil || loaded != conn || loaded.Host() != "fusen.me.workers.dev" {
		t.Fatalf("loaded %+v %v", loaded, err)
	}
	if token.New() == conn.Secret || len(conn.Secret) < 40 {
		t.Errorf("secrets must be long and new each time: %q", conn.Secret)
	}
	err = Forget(file)
	if err != nil {
		t.Fatal(err)
	}
	_, err = Load(file)
	if !errors.Is(err, ErrNotConnected) {
		t.Errorf("after forgetting: %v", err)
	}
	_, err = os.Stat(secretFile(file))
	if !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("the secret is still saved after forgetting: %v", err)
	}
	err = Forget(file)
	if err != nil {
		t.Errorf("forgetting twice: %v", err)
	}
}

type worker struct {
	t       *testing.T
	secret  string
	answer  func(w http.ResponseWriter, r *http.Request)
	method  string
	path    string
	auth    string
	meta    map[string]any
	files   map[string]string
	payload map[string]any
}

func newWorker(t *testing.T, answer func(w http.ResponseWriter, r *http.Request)) (*worker, *Client) {
	t.Helper()
	fake := &worker{t: t, secret: "s3cret", answer: answer, files: map[string]string{}}
	srv := httptest.NewServer(fake)
	t.Cleanup(srv.Close)
	return fake, NewClient(&Connection{Name: "fusen", URL: srv.URL, Secret: fake.secret})
}

func (f *worker) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.method, f.path, f.auth = r.Method, r.URL.Path, r.Header.Get("Authorization")
	if strings.HasPrefix(r.Header.Get("Content-Type"), "multipart/form-data") {
		f.readForm(r)
	} else if r.Body != nil {
		_ = json.NewDecoder(r.Body).Decode(&f.payload)
	}
	f.answer(w, r)
}

func (f *worker) readForm(r *http.Request) {
	err := r.ParseMultipartForm(1 << 20)
	if err != nil {
		f.t.Error(err)
	}
	err = json.Unmarshal([]byte(r.FormValue("meta")), &f.meta)
	if err != nil {
		f.t.Error(err)
	}
	for name, headers := range r.MultipartForm.File {
		file, err := headers[0].Open()
		if err != nil {
			f.t.Fatal(err)
		}
		data, _ := io.ReadAll(file)
		f.files[name] = string(data)
	}
}

func answerJSON(body string) func(http.ResponseWriter, *http.Request) {
	return func(w http.ResponseWriter, _ *http.Request) { _, _ = io.WriteString(w, body) }
}

func TestPutUploadsThePageAsFiles(t *testing.T) {
	t.Parallel()
	fake, client := newWorker(t, answerJSON(`{"published":"p_1"}`))
	expires := time.Date(2026, 12, 10, 15, 0, 0, 0, time.UTC)
	page := &Page{
		ID: "p_1", Token: "tok", Title: "Plan", Version: 3, ExpiresAt: &expires,
		Shell: []byte("<shell>"), Content: []byte("\xff<page>"), ShellPolicy: "shell-csp", ContentPolicy: "content-csp",
		Threads: []store.Thread{{ID: "c_1", Body: "hi"}},
	}
	err := client.Put(context.Background(), page)
	if err != nil {
		t.Fatal(err)
	}
	if fake.method != http.MethodPut || fake.path != "/_owner/pages/p_1" || fake.auth != "Bearer s3cret" {
		t.Errorf("request: %s %s %q", fake.method, fake.path, fake.auth)
	}
	if fake.files["shell"] != "<shell>" || fake.files["content"] != "\xff<page>" {
		t.Errorf("files must arrive byte for byte: %q", fake.files)
	}
	threads, _ := fake.meta["threads"].([]any)
	if fake.meta["token"] != "tok" || fake.meta["version"] != 3.0 || fake.meta["expiresAt"] != "2026-12-10T15:00:00Z" ||
		fake.meta["shellPolicy"] != "shell-csp" || len(threads) != 1 {
		t.Errorf("meta: %+v", fake.meta)
	}
}

func TestSyncSendsThreadsAndReadsEntries(t *testing.T) {
	t.Parallel()
	fake, client := newWorker(t, answerJSON(`{"entries":[{"id":"c_1","pageId":"p_1","guestId":"g","body":"hi","deleted":false}],"rev":7}`))
	answer, err := client.Sync(context.Background(), &SyncRequest{Ack: 4, Threads: map[string][]store.Thread{"p_1": {}}})
	if err != nil {
		t.Fatal(err)
	}
	if fake.path != "/_owner/sync" || fake.payload["ack"] != 4.0 || fake.payload["threads"] == nil {
		t.Errorf("sent %s %+v", fake.path, fake.payload)
	}
	if answer.Rev != 7 || len(answer.Entries) != 1 || answer.Entries[0].Body != "hi" {
		t.Errorf("answer: %+v", answer)
	}
}

func TestExpiryAndDeleteNameThePage(t *testing.T) {
	t.Parallel()
	fake, client := newWorker(t, answerJSON(`{}`))
	err := client.SetExpiry(context.Background(), "p/1", nil)
	if err != nil {
		t.Fatal(err)
	}
	if fake.method != http.MethodPatch || fake.path != "/_owner/pages/p/1" || fake.payload["expiresAt"] != nil {
		t.Errorf("set expiry: %s %s %+v", fake.method, fake.path, fake.payload)
	}
	err = client.Delete(context.Background(), "p_1")
	if err != nil || fake.method != http.MethodDelete {
		t.Errorf("delete: %s %v", fake.method, err)
	}
}

func TestRefusalsSayWhy(t *testing.T) {
	t.Parallel()
	_, client := newWorker(t, func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusConflict)
		_, _ = io.WriteString(w, `{"error":"another page has this link"}`)
	})
	err := client.Delete(context.Background(), "p_1")
	if !errors.Is(err, ErrWorker) || !strings.Contains(err.Error(), "another page has this link") {
		t.Errorf("err = %v", err)
	}
	_, unknown := newWorker(t, func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusUnauthorized) })
	_, err = unknown.Info(context.Background())
	if err == nil || !strings.Contains(err.Error(), "fusen connect cloudflare") {
		t.Errorf("a Worker that doesn't know fusen's secret: %v", err)
	}
}

func TestConnectionKeepsItsAccountAndLoadsOldFiles(t *testing.T) {
	t.Parallel()
	file := filepath.Join(t.TempDir(), "cloudflare.json")
	saved := Connection{
		Name: "fusen", URL: "https://fusen.me.workers.dev", Secret: "s",
		AccountID: "a1", AccountName: "Me",
	}
	err := Save(file, &saved)
	if err != nil {
		t.Fatal(err)
	}
	got, err := Load(file)
	if err != nil || got != saved {
		t.Fatalf("round trip: %+v %v", got, err)
	}
	err = os.Remove(secretFile(file))
	if err != nil {
		t.Fatal(err)
	}
	_, err = Load(file)
	if !errors.Is(err, ErrNotConnected) {
		t.Errorf("a connection without its secret: %v", err)
	}
}

func TestBlobsGoUpAndComeDownAsTheyAre(t *testing.T) {
	t.Parallel()
	var sent []byte
	var asked []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked = append(asked, r.Method+" "+r.URL.Path)
		switch {
		case r.Method == http.MethodPut:
			sent, _ = io.ReadAll(r.Body)
		case strings.HasSuffix(r.URL.Path, "/blobs"):
			_, _ = io.WriteString(w, `{"readings":["aa"],"photos":[]}`)
		case strings.HasSuffix(r.URL.Path, "/gone"):
			w.WriteHeader(http.StatusNotFound)
		default:
			_, _ = io.WriteString(w, "\xffimage")
		}
	}))
	t.Cleanup(srv.Close)
	client := NewClient(&Connection{URL: srv.URL, Secret: "s3cret"})
	ctx := context.Background()

	there, err := client.Blobs(ctx, "p_1")
	if err != nil || !slices.Equal(there.Readings, []string{"aa"}) || len(there.Photos) != 0 {
		t.Fatalf("what the Worker has: %+v %v", there, err)
	}
	err = client.PutBlob(ctx, "p_1", BlobPhotos, "bb", []byte("\xffimage"))
	if err != nil || string(sent) != "\xffimage" {
		t.Errorf("sent %q %v", sent, err)
	}
	data, err := client.Blob(ctx, "p_1", BlobPhotos, "bb")
	if err != nil || string(data) != "\xffimage" {
		t.Errorf("got %q %v", data, err)
	}
	_, err = client.Blob(ctx, "p_1", BlobReadings, "gone")
	if !errors.Is(err, ErrNoBlob) {
		t.Errorf("a blob the Worker lacks: %v", err)
	}
	want := []string{
		"GET /_owner/pages/p_1/blobs", "PUT /_owner/pages/p_1/blobs/photos/bb",
		"GET /_owner/pages/p_1/blobs/photos/bb", "GET /_owner/pages/p_1/blobs/readings/gone",
	}
	if !slices.Equal(asked, want) {
		t.Errorf("asked %v", asked)
	}
}

func TestNoMoreOfABlobIsReadThanItsKindMayHold(t *testing.T) {
	t.Parallel()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write(make([]byte, 3<<20))
	}))
	t.Cleanup(srv.Close)
	client := NewClient(&Connection{URL: srv.URL, Secret: "s3cret"})
	for kind, kilobytes := range map[string]int{
		BlobReadings: web.Limits().ReadingKilobytes, BlobPhotos: web.Limits().PhotoKilobytes,
	} {
		data, err := client.Blob(context.Background(), "p_1", kind, "aa")
		if err != nil || len(data) != kilobytes*1024+1 {
			t.Errorf("%s: %d bytes %v, want %d", kind, len(data), err, kilobytes*1024+1)
		}
	}
}

func TestPlacesGoWithTheListsAndComeBackWithAnEntry(t *testing.T) {
	t.Parallel()
	place := store.Place{Source: "s1", Reading: "aa", Memory: json.RawMessage(`{"from":0}`)}
	fake, client := newWorker(t, answerJSON(`{"missing":["p_2"],"entries":[{"id":"c_1",`+
		`"place":{"source":"s1","reading":"aa","memory":{"from":0}},"photo":{"id":"bb","width":3,"shows":"x"}}]}`))
	err := client.Put(context.Background(), &Page{ID: "p_1", Source: "s1", Places: map[string]store.Place{"c_1": place}})
	if err != nil {
		t.Fatal(err)
	}
	placed, _ := fake.meta["places"].(map[string]any)
	if fake.meta["source"] != "s1" || placed["c_1"] == nil {
		t.Errorf("meta: %+v", fake.meta)
	}
	answer, err := client.Sync(context.Background(), &SyncRequest{Places: map[string]map[string]store.Place{"p_1": {"c_1": place}}})
	if err != nil {
		t.Fatal(err)
	}
	if fake.payload["places"] == nil || !slices.Equal(answer.Missing, []string{"p_2"}) {
		t.Errorf("sent %+v, missing %v", fake.payload, answer.Missing)
	}
	taken := answer.Entries[0]
	if taken.Place == nil || taken.Place.Reading != "aa" || taken.Photo == nil || taken.Photo.ID != "bb" || taken.Photo.Width != 3 {
		t.Errorf("entry: %+v", taken)
	}
}

func TestAWorkerWithNoPlaceForFilesIsAnOlderOne(t *testing.T) {
	t.Parallel()
	srv := httptest.NewServer(http.NotFoundHandler())
	t.Cleanup(srv.Close)

	_, err := NewClient(&Connection{URL: srv.URL, Secret: "s3cret"}).Blobs(context.Background(), "p_1")

	if !errors.Is(err, ErrOldWorker) || !errors.Is(err, ErrWorker) {
		t.Errorf("%v", err)
	}
}
