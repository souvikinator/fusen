package cloudflare

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"path"
	"regexp"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/souvikinator/fusen/web"
)

type fixedToken string

var errRefused = errors.New("the owner token is refused: log in again")

func (f fixedToken) Token(context.Context) (string, error) { return string(f), nil }

func (fixedToken) Refused() error { return errRefused }

type part struct {
	name     string
	filename string
	kind     string
	data     []byte
}

type request struct {
	method string
	path   string
	query  string
	auth   string
	json   []byte
	parts  []part
}

type fakeCloudflare struct {
	mu       sync.Mutex
	requests []request

	exists       bool
	tag          string
	subdomain    string
	noAddress    bool
	emptyAddress bool
	bucket       func(hashes map[string]string) []string
	status       int
}

func (f *fakeCloudflare) find(method, suffix string) []request {
	f.mu.Lock()
	defer f.mu.Unlock()
	var found []request
	for _, req := range f.requests {
		if req.method == method && strings.HasSuffix(req.path, suffix) {
			found = append(found, req)
		}
	}
	return found
}

func reply(w http.ResponseWriter, status int, body string) {
	w.WriteHeader(status)
	_, err := io.WriteString(w, body)
	if err != nil {
		panic(err)
	}
}

func success(result string) string { return `{"success":true,"errors":[],"result":` + result + `}` }

func failure(code int, message string) string {
	return fmt.Sprintf(`{"success":false,"errors":[{"code":%d,"message":%q}],"result":null}`, code, message)
}

func readParts(r *http.Request) ([]part, error) {
	kind, params, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || kind != "multipart/form-data" {
		return nil, err
	}
	reader := multipart.NewReader(r.Body, params["boundary"])
	var parts []part
	for {
		next, err := reader.NextPart()
		if errors.Is(err, io.EOF) {
			return parts, nil
		}
		if err != nil {
			return nil, err
		}
		data, err := io.ReadAll(next)
		if err != nil {
			return nil, err
		}
		parts = append(parts, part{name: next.FormName(), filename: next.FileName(), kind: next.Header.Get("Content-Type"), data: data})
	}
}

func (f *fakeCloudflare) handle(t *testing.T, w http.ResponseWriter, r *http.Request) {
	t.Helper()
	req := request{method: r.Method, path: r.URL.Path, query: r.URL.RawQuery, auth: r.Header.Get("Authorization")}
	if strings.HasPrefix(r.Header.Get("Content-Type"), "multipart/") {
		parts, err := readParts(r)
		if err != nil {
			t.Error(err)
		}
		req.parts = parts
	} else {
		raw, err := io.ReadAll(r.Body)
		if err != nil {
			t.Error(err)
		}
		req.json = raw
	}
	f.mu.Lock()
	f.requests = append(f.requests, req)
	f.mu.Unlock()
	if f.status != 0 {
		reply(w, f.status, failure(10000, "Authentication error"))
		return
	}
	switch {
	case r.URL.Path == "/user":
		reply(w, http.StatusOK, success(`{"email":"me@example.com"}`))
	case r.URL.Path == "/accounts":
		pages := map[string]string{
			"1": `{"success":true,"errors":[],"result":[{"id":"a1","name":"Me"}],"result_info":{"total_pages":2}}`,
			"2": `{"success":true,"errors":[],"result":[{"id":"a2","name":"Work"}],"result_info":{"total_pages":2}}`,
		}
		reply(w, http.StatusOK, pages[r.URL.Query().Get("page")])
	case strings.Contains(r.URL.Path, "/workers/services/"):
		f.serveService(w)
	case strings.HasSuffix(r.URL.Path, "/assets-upload-session"):
		f.serveSession(t, w, req)
	case strings.HasSuffix(r.URL.Path, "/workers/assets/upload"):
		reply(w, http.StatusCreated, success(`{"jwt":"completion-jwt"}`))
	case r.Method == http.MethodPut && strings.Contains(r.URL.Path, "/workers/scripts/"):
		reply(w, http.StatusOK, success(`{}`))
	case strings.HasSuffix(r.URL.Path, "/subdomain") && r.Method == http.MethodPost:
		reply(w, http.StatusOK, success(`{"enabled":true}`))
	case strings.HasSuffix(r.URL.Path, "/workers/subdomain"):
		if f.noAddress {
			reply(w, http.StatusNotFound, failure(10007, "no subdomain"))
			return
		}
		name := f.subdomain
		if f.emptyAddress {
			name = ""
		}
		reply(w, http.StatusOK, success(`{"subdomain":"`+name+`"}`))
	default:
		reply(w, http.StatusNotFound, failure(1000, "no such route "+r.URL.Path))
	}
}

func (f *fakeCloudflare) serveService(w http.ResponseWriter) {
	if !f.exists {
		reply(w, http.StatusNotFound, failure(codeNotFound, "workers.api.error.script_not_found"))
		return
	}
	reply(w, http.StatusOK, success(`{"default_environment":{"script":{"migration_tag":"`+f.tag+`"}}}`))
}

func (f *fakeCloudflare) serveSession(t *testing.T, w http.ResponseWriter, req request) {
	t.Helper()
	var posted struct {
		Manifest map[string]manifestEntry `json:"manifest"`
	}
	err := json.Unmarshal(req.json, &posted)
	if err != nil {
		t.Error(err)
	}
	hashes := map[string]string{}
	for file, entry := range posted.Manifest {
		hashes[file] = entry.Hash
	}
	wanted := f.bucket(hashes)
	buckets := [][]string{}
	if len(wanted) > 0 {
		buckets = append(buckets, wanted)
	}
	encoded, err := json.Marshal(buckets)
	if err != nil {
		t.Error(err)
	}
	reply(w, http.StatusOK, success(`{"jwt":"session-jwt","buckets":`+string(encoded)+`}`))
}

func newFake(t *testing.T, fake *fakeCloudflare) *Deployer {
	t.Helper()
	if fake.subdomain == "" {
		fake.subdomain = "me"
	}
	if fake.bucket == nil {
		fake.bucket = func(map[string]string) []string { return nil }
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { fake.handle(t, w, r) }))
	t.Cleanup(server.Close)
	return NewDeployer(server.URL, fixedToken("owner-token"))
}

var testWorker = Worker{Name: "fusen", Version: "1.2.3", Site: "https://fusen.example/"}

func TestIdentityReadsEveryPageOfAccounts(t *testing.T) {
	t.Parallel()
	fake := &fakeCloudflare{}
	identity, err := newFake(t, fake).Identity(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	want := []Account{{ID: "a1", Name: "Me"}, {ID: "a2", Name: "Work"}}
	if identity.Email != "me@example.com" || !slices.Equal(identity.Accounts, want) {
		t.Errorf("identity = %+v", identity)
	}
	pages := fake.find(http.MethodGet, "/accounts")
	if len(pages) != 2 || !strings.Contains(pages[0].query, "page=1") || !strings.Contains(pages[1].query, "page=2") {
		t.Errorf("accounts requests = %+v", pages)
	}
	if pages[0].auth != "Bearer owner-token" {
		t.Errorf("Authorization = %q", pages[0].auth)
	}
}

func TestWorkerExistsTellsMissingFromBroken(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	exists, err := newFake(t, &fakeCloudflare{exists: true, tag: "v1"}).WorkerExists(ctx, "a1", "fusen")
	if err != nil || !exists {
		t.Errorf("a Worker that answers: %v %v", exists, err)
	}
	exists, err = newFake(t, &fakeCloudflare{}).WorkerExists(ctx, "a1", "fusen")
	if err != nil || exists {
		t.Errorf("a missing Worker (code 10007): %v %v", exists, err)
	}
	_, err = newFake(t, &fakeCloudflare{status: http.StatusForbidden}).WorkerExists(ctx, "a1", "fusen")
	if !errors.Is(err, ErrCloudflare) || !strings.Contains(err.Error(), "Authentication error") {
		t.Errorf("another failure: %v", err)
	}
}

func partsNamed(req request) map[string]part {
	named := map[string]part{}
	for _, p := range req.parts {
		named[p.name] = p
	}
	return named
}

func TestDeployOfANewWorkerUploadsOnlyWhatCloudflareAsksFor(t *testing.T) {
	t.Parallel()
	fake := &fakeCloudflare{}
	var favicon string
	fake.bucket = func(hashes map[string]string) []string {
		favicon = hashes["/favicon.svg"]
		return []string{favicon}
	}
	address, err := newFake(t, fake).Deploy(context.Background(), "a1", testWorker, "s3cret")
	if err != nil {
		t.Fatal(err)
	}
	if address != "https://fusen.me.workers.dev" {
		t.Errorf("address = %q", address)
	}

	session := fake.find(http.MethodPost, "/workers/scripts/fusen/assets-upload-session")
	if len(session) != 1 {
		t.Fatalf("session requests = %d", len(session))
	}
	var manifest struct {
		Manifest map[string]manifestEntry `json:"manifest"`
	}
	err = json.Unmarshal(session[0].json, &manifest)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"/favicon.svg", "/_fusen/app.js", "/_fusen/vendor/htm-preact.js"} {
		entry, ok := manifest.Manifest[want]
		if !ok || len(entry.Hash) != 32 {
			t.Errorf("manifest lacks %s with a 32 character hash: %+v", want, entry)
		}
	}
	if manifest.Manifest["/favicon.svg"].Size != len(web.Logo) {
		t.Errorf("favicon size = %d", manifest.Manifest["/favicon.svg"].Size)
	}

	uploads := fake.find(http.MethodPost, "/workers/assets/upload")
	if len(uploads) != 1 {
		t.Fatalf("one bucket was asked for, %d uploads were made", len(uploads))
	}
	upload := uploads[0]
	if upload.auth != "Bearer session-jwt" || upload.query != "base64=true" {
		t.Errorf("upload auth %q query %q: it must use the session's JWT", upload.auth, upload.query)
	}
	if len(upload.parts) != 1 || upload.parts[0].name != favicon || upload.parts[0].filename != favicon {
		t.Fatalf("only the favicon was asked for: %+v", upload.parts)
	}
	if upload.parts[0].kind != "image/svg+xml" {
		t.Errorf("content type = %q", upload.parts[0].kind)
	}
	decoded, err := base64.StdEncoding.DecodeString(string(upload.parts[0].data))
	if err != nil || !bytes.Equal(decoded, web.Logo) {
		t.Errorf("the body is the file in base64: %v", err)
	}

	script := fake.find(http.MethodPut, "/workers/scripts/fusen")
	if len(script) != 1 || script[0].auth != "Bearer owner-token" {
		t.Fatalf("script requests = %+v", script)
	}
	named := partsNamed(script[0])
	for _, module := range []string{"worker/index.js", "worker/rules.js", "overlay/state.js", "notice.html"} {
		_, ok := named[module]
		if !ok {
			t.Errorf("module %s missing from the upload", module)
		}
	}
	if named["worker/index.js"].kind != moduleType || named["notice.html"].kind != textType {
		t.Errorf("module types: %q %q", named["worker/index.js"].kind, named["notice.html"].kind)
	}
	if !strings.Contains(string(named["notice.html"].data), `href="https://fusen.example/"`) {
		t.Error("the dead link page links to the website")
	}
	checkMetadata(t, named["metadata"].data, true, "completion-jwt")

	subdomain := fake.find(http.MethodPost, "/workers/scripts/fusen/subdomain")
	if len(subdomain) != 1 || string(subdomain[0].json) != `{"enabled":true}` {
		t.Errorf("subdomain requests = %+v", subdomain)
	}
}

func checkMetadata(t *testing.T, raw []byte, migrates bool, assetsJWT string) {
	t.Helper()
	var meta struct {
		MainModule         string            `json:"main_module"`
		CompatibilityDate  string            `json:"compatibility_date"`
		Bindings           []binding         `json:"bindings"`
		Migrations         *migrations       `json:"migrations"`
		CodeUpdateStrategy map[string]string `json:"code_update_strategy"`
		Assets             struct {
			JWT    string            `json:"jwt"`
			Config map[string]string `json:"config"`
		} `json:"assets"`
	}
	err := json.Unmarshal(raw, &meta)
	if err != nil {
		t.Fatal(err)
	}
	if meta.MainModule != "worker/index.js" || meta.CompatibilityDate != compatibilityDate {
		t.Errorf("metadata = %+v", meta)
	}
	want := []binding{
		{Name: "PAGES", Type: "durable_object_namespace", ClassName: "Pages"},
		{Name: "OWNER_SECRET", Type: "secret_text", Text: "s3cret"},
		{Name: "FUSEN_VERSION", Type: "plain_text", Text: "1.2.3"},
	}
	if !slices.Equal(meta.Bindings, want) {
		t.Errorf("bindings = %+v", meta.Bindings)
	}
	if meta.CodeUpdateStrategy["mode"] != "immediate" {
		t.Errorf("a busy Durable Object must restart on the new secret at once: %+v", meta.CodeUpdateStrategy)
	}
	if meta.Assets.JWT != assetsJWT {
		t.Errorf("assets JWT = %q, want %q", meta.Assets.JWT, assetsJWT)
	}
	if !strings.Contains(meta.Assets.Config["_headers"], "/_fusen/*") {
		t.Errorf("_headers = %q", meta.Assets.Config["_headers"])
	}
	if migrates {
		if meta.Migrations == nil || meta.Migrations.NewTag != "v1" || len(meta.Migrations.Steps) != 1 {
			t.Errorf("migrations = %+v", meta.Migrations)
		}
	} else if meta.Migrations != nil {
		t.Errorf("an existing Worker must not migrate again: %+v", meta.Migrations)
	}
}

func TestDeployOfAnExistingWorkerSendsNoMigration(t *testing.T) {
	t.Parallel()
	fake := &fakeCloudflare{exists: true, tag: "v1", subdomain: "someone"}
	address, err := newFake(t, fake).Deploy(context.Background(), "a1", testWorker, "s3cret")
	if err != nil {
		t.Fatal(err)
	}
	if address != "https://fusen.someone.workers.dev" {
		t.Errorf("address = %q", address)
	}
	script := fake.find(http.MethodPut, "/workers/scripts/fusen")
	if len(script) != 1 {
		t.Fatalf("script requests = %d", len(script))
	}
	checkMetadata(t, partsNamed(script[0])["metadata"].data, false, "session-jwt")
	if len(fake.find(http.MethodPost, "/workers/assets/upload")) != 0 {
		t.Error("nothing was asked for, so nothing is uploaded")
	}
}

func TestDeployRefusesAnUnknownMigration(t *testing.T) {
	t.Parallel()
	fake := &fakeCloudflare{exists: true, tag: "v7"}
	_, err := newFake(t, fake).Deploy(context.Background(), "a1", testWorker, "s")
	if !errors.Is(err, errMigration) || !strings.Contains(err.Error(), "v7") {
		t.Errorf("err = %v", err)
	}
	if len(fake.find(http.MethodPut, "/workers/scripts/fusen")) != 0 {
		t.Error("nothing is deployed over a migration fusen doesn't know")
	}
}

func TestDeployWithoutAWorkersDevNameSaysWhereToChooseOne(t *testing.T) {
	t.Parallel()
	for name, fake := range map[string]*fakeCloudflare{
		"no name at all": {noAddress: true},
		"an empty name":  {emptyAddress: true},
	} {
		_, err := newFake(t, fake).Deploy(context.Background(), "a1", testWorker, "s")
		if !errors.Is(err, errNoAddress) || !strings.Contains(err.Error(), "Workers page") {
			t.Errorf("%s: err = %v", name, err)
		}
	}
}

// Cloudflare answers 401 when the token lacks a permission, and 403 when it doesn't know the token (9109) or the
// account (also 9109). No answer says for certain that the login is gone, so none says to log in again; a refresh the
// token endpoint refuses does.
func TestARefusalPassesOnWhatCloudflareSaid(t *testing.T) {
	t.Parallel()
	fake := &fakeCloudflare{status: http.StatusUnauthorized}
	_, err := newFake(t, fake).Identity(context.Background())
	want := "Cloudflare: Authentication error (10000)"
	if !errors.Is(err, ErrCloudflare) || errors.Is(err, errRefused) || err.Error() != want {
		t.Errorf("err = %v, want %s", err, want)
	}
}

var (
	importSpecifier = regexp.MustCompile(`(?m)(?:^\s*import\s+|\bfrom\s+)'([^']+)'`)
	relativeImport  = regexp.MustCompile(`^\.{1,2}/`)
)

func TestEveryImportInTheBundleIsInTheBundle(t *testing.T) {
	t.Parallel()
	files, err := makeBundle(testWorker)
	if err != nil {
		t.Fatal(err)
	}
	names := map[string]bool{}
	for _, module := range files.modules {
		names[module.name] = true
	}
	checked := 0
	for _, module := range files.modules {
		for _, match := range importSpecifier.FindAllSubmatch(module.data, -1) {
			specifier := string(match[1])
			if specifier == "cloudflare:workers" {
				continue
			}
			if !relativeImport.MatchString(specifier) {
				t.Errorf("%s imports %q, which the Worker can't resolve", module.name, specifier)
				continue
			}
			checked++
			resolved := path.Join(path.Dir(module.name), specifier)
			if !names[resolved] {
				t.Errorf("%s imports %s, which is not in the bundle", module.name, resolved)
			}
		}
	}
	if checked == 0 {
		t.Error("no imports were found: the check reads nothing")
	}
}
