package gist

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

type fixedToken string

var errRefused = errors.New("the token is refused: log in again")

func (f fixedToken) Token(context.Context) (string, error) { return string(f), nil }

func (fixedToken) Refused() error { return errRefused }

type failingToken struct{ err error }

func (f failingToken) Token(context.Context) (string, error) { return "", f.err }

func (failingToken) Refused() error { return errRefused }

type seen struct {
	method string
	path   string
	auth   string
	body   struct {
		Description string `json:"description"`
		Public      *bool  `json:"public"`
		Files       map[string]*struct {
			Content string `json:"content"`
		} `json:"files"`
	}
}

type fakeGitHub struct {
	mu    sync.Mutex
	calls []seen
}

func (g *fakeGitHub) serve(t *testing.T, answer func(call seen) (int, string)) *Publisher {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		call := seen{method: r.Method, path: r.URL.Path, auth: r.Header.Get("Authorization")}
		raw, err := io.ReadAll(r.Body)
		if err != nil {
			t.Error(err)
		}
		if len(raw) > 0 {
			err = json.Unmarshal(raw, &call.body)
			if err != nil {
				t.Error(err)
			}
		}
		g.mu.Lock()
		g.calls = append(g.calls, call)
		g.mu.Unlock()
		status, body := answer(call)
		w.WriteHeader(status)
		_, err = io.WriteString(w, body)
		if err != nil {
			t.Error(err)
		}
	}))
	t.Cleanup(server.Close)
	return New(server.URL, fixedToken("tok123"))
}

func created(id string) func(seen) (int, string) {
	return func(seen) (int, string) { return http.StatusOK, `{"id":"` + id + `"}` }
}

func TestCreatesASecretGist(t *testing.T) {
	t.Parallel()
	var fake fakeGitHub
	p := fake.serve(t, created("g1"))
	got, err := p.Publish(context.Background(), &Request{Filename: "plan.html", Description: "fusen: Plan", HTML: []byte("<p>1</p>")})
	if err != nil || got.ID != "g1" {
		t.Fatalf("create: %+v %v", got, err)
	}
	call := fake.calls[0]
	if call.method != http.MethodPost || call.path != "/gists" {
		t.Errorf("create call = %s %s", call.method, call.path)
	}
	if call.body.Public == nil || *call.body.Public {
		t.Error("a new gist must be secret: public false")
	}
	file := call.body.Files["plan.html"]
	if file == nil || file.Content != "<p>1</p>" || call.body.Description != "fusen: Plan" {
		t.Errorf("body = %+v", call.body)
	}
}

func TestSendsTheBearerToken(t *testing.T) {
	t.Parallel()
	var fake fakeGitHub
	p := fake.serve(t, func(seen) (int, string) { return http.StatusOK, `{"login":"octo"}` })
	_, err := p.Account(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if fake.calls[0].auth != "Bearer tok123" {
		t.Errorf("Authorization = %q", fake.calls[0].auth)
	}
}

func TestUpdateKeepsTheIDAndDeletesTheRenamedFile(t *testing.T) {
	t.Parallel()
	var fake fakeGitHub
	p := fake.serve(t, created("g1"))
	got, err := p.Publish(context.Background(), &Request{ID: "g1", Filename: "new.html", OldFilename: "plan.html", HTML: []byte("<p>2</p>")})
	if err != nil || got.ID != "g1" {
		t.Fatalf("update: %+v %v", got, err)
	}
	call := fake.calls[0]
	if call.method != http.MethodPatch || call.path != "/gists/g1" {
		t.Errorf("update call = %s %s", call.method, call.path)
	}
	oldFile, hasOld := call.body.Files["plan.html"]
	if !hasOld || oldFile != nil {
		t.Errorf("the renamed file must be sent as null to delete it: %+v", call.body.Files)
	}
	if call.body.Files["new.html"] == nil {
		t.Errorf("the new file is missing: %+v", call.body.Files)
	}
	if call.body.Public != nil {
		t.Error("an update must not touch visibility")
	}
}

func TestUpdateWithTheSameNameDeletesNothing(t *testing.T) {
	t.Parallel()
	var fake fakeGitHub
	p := fake.serve(t, created("g1"))
	_, err := p.Publish(context.Background(), &Request{ID: "g1", Filename: "a.html", OldFilename: "a.html"})
	if err != nil {
		t.Fatal(err)
	}
	if len(fake.calls[0].body.Files) != 1 {
		t.Errorf("files = %+v", fake.calls[0].body.Files)
	}
}

func TestAGistDeletedOnGitHubIsCreatedAgain(t *testing.T) {
	t.Parallel()
	var fake fakeGitHub
	p := fake.serve(t, func(call seen) (int, string) {
		if call.method == http.MethodPatch {
			return http.StatusNotFound, `{"message":"Not Found"}`
		}
		return http.StatusCreated, `{"id":"g2"}`
	})
	got, err := p.Publish(context.Background(), &Request{ID: "gone", Filename: "a.html"})
	if err != nil || got.ID != "g2" || len(fake.calls) != 2 {
		t.Fatalf("got %+v %v after %d calls", got, err, len(fake.calls))
	}
	if fake.calls[1].method != http.MethodPost {
		t.Errorf("the second call = %s", fake.calls[1].method)
	}
}

func TestDeleteTreatsAMissingGistAsDone(t *testing.T) {
	t.Parallel()
	var fake fakeGitHub
	p := fake.serve(t, func(call seen) (int, string) {
		switch call.path {
		case "/gists/g1":
			return http.StatusNoContent, ""
		case "/gists/gone":
			return http.StatusNotFound, `{"message":"Not Found"}`
		default:
			return http.StatusInternalServerError, `{"message":"boom"}`
		}
	})
	ctx := context.Background()
	err := p.Delete(ctx, "g1")
	if err != nil {
		t.Errorf("delete: %v", err)
	}
	err = p.Delete(ctx, "gone")
	if err != nil {
		t.Errorf("deleting a gist that is already gone: %v", err)
	}
	err = p.Delete(ctx, "broken")
	if !errors.Is(err, ErrGitHub) || !strings.Contains(err.Error(), "boom") {
		t.Errorf("a failed delete: %v", err)
	}
	if fake.calls[0].method != http.MethodDelete {
		t.Errorf("method = %s", fake.calls[0].method)
	}
}

func TestAccountReadsTheLogin(t *testing.T) {
	t.Parallel()
	var fake fakeGitHub
	p := fake.serve(t, func(seen) (int, string) { return http.StatusOK, `{"login":"octo"}` })
	account, err := p.Account(context.Background())
	if err != nil || account != "octo" {
		t.Errorf("account: %q %v", account, err)
	}
	if fake.calls[0].path != "/user" {
		t.Errorf("path = %s", fake.calls[0].path)
	}
}

func TestAnAccountWithoutALoginIsAnError(t *testing.T) {
	t.Parallel()
	var fake fakeGitHub
	p := fake.serve(t, func(seen) (int, string) { return http.StatusOK, `{}` })
	_, err := p.Account(context.Background())
	if !errors.Is(err, ErrGitHub) {
		t.Errorf("err = %v", err)
	}
}

func TestAnExpiredLoginSaysToConnectAgain(t *testing.T) {
	t.Parallel()
	var fake fakeGitHub
	p := fake.serve(t, func(seen) (int, string) { return http.StatusUnauthorized, `{"message":"Bad credentials"}` })
	_, err := p.Publish(context.Background(), &Request{Filename: "a.html"})
	if !errors.Is(err, ErrGitHub) || !errors.Is(err, errRefused) || err.Error() != errRefused.Error() {
		t.Errorf("err = %v, want %v", err, errRefused)
	}
}

func TestOtherRefusalsAreNotAnExpiredLogin(t *testing.T) {
	t.Parallel()
	var fake fakeGitHub
	p := fake.serve(t, func(seen) (int, string) { return http.StatusForbidden, `{"message":"Resource not accessible"}` })
	_, err := p.Publish(context.Background(), &Request{Filename: "a.html"})
	if !errors.Is(err, ErrGitHub) || errors.Is(err, errRefused) {
		t.Errorf("err = %v", err)
	}
}

func TestErrorsFromGitHubWrapErrGitHub(t *testing.T) {
	t.Parallel()
	var fake fakeGitHub
	p := fake.serve(t, func(seen) (int, string) { return http.StatusUnprocessableEntity, `{"message":"Validation Failed"}` })
	_, err := p.Publish(context.Background(), &Request{Filename: "a.html"})
	if !errors.Is(err, ErrGitHub) || !strings.Contains(err.Error(), "Validation Failed") {
		t.Errorf("err = %v", err)
	}
}

func TestAnAnswerWithoutAnIDIsAnError(t *testing.T) {
	t.Parallel()
	var fake fakeGitHub
	p := fake.serve(t, func(seen) (int, string) { return http.StatusOK, `{}` })
	_, err := p.Publish(context.Background(), &Request{Filename: "a.html"})
	if !errors.Is(err, ErrGitHub) {
		t.Errorf("err = %v", err)
	}
}

func TestAMissingTokenStopsBeforeAnyCall(t *testing.T) {
	t.Parallel()
	errNoToken := errors.New("no token")
	p := New("http://127.0.0.1:1", failingToken{err: errNoToken})
	_, err := p.Account(context.Background())
	if !errors.Is(err, errNoToken) {
		t.Errorf("err = %v", err)
	}
}

func TestLink(t *testing.T) {
	t.Parallel()
	for viewer, want := range map[string]string{
		"https://gistpreview.github.io/":     "https://gistpreview.github.io/?abc",
		"https://me.github.io/fusen/viewer?": "https://me.github.io/fusen/viewer?abc",
	} {
		got := Link(viewer, "abc")
		if got != want {
			t.Errorf("Link(%q) = %q, want %q", viewer, got, want)
		}
	}
}
