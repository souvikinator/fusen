package login

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"golang.org/x/oauth2"

	"github.com/souvikinator/fusen/internal/config"
)

func noEnv(string) string { return "" }

func envOf(values map[string]string) func(string) string {
	return func(name string) string { return values[name] }
}

func TestClientIDPrefersTheChosenOverTheBuiltIn(t *testing.T) {
	t.Parallel()
	got, err := Cloudflare.ClientID("mine", "builtin")
	if err != nil || got != "mine" {
		t.Errorf("chosen: %q %v", got, err)
	}
	got, err = Cloudflare.ClientID("", "builtin")
	if err != nil || got != "builtin" {
		t.Errorf("built in: %q %v", got, err)
	}
}

func TestWithoutAnyClientTheErrorSaysHowToChooseOne(t *testing.T) {
	t.Parallel()
	_, err := Cloudflare.ClientID("", "")
	if !errors.Is(err, ErrNoClient) || !strings.Contains(err.Error(), "fusen connect cloudflare --client-id") {
		t.Errorf("err = %v", err)
	}
	_, err = GitHub.ClientID("", "")
	if !errors.Is(err, ErrNoClient) || !strings.Contains(err.Error(), "fusen connect gist --client-id") {
		t.Errorf("err = %v", err)
	}
}

type fakeAuthServer struct {
	mu     sync.Mutex
	forms  []url.Values
	answer func(form url.Values) (int, string)
}

func (f *fakeAuthServer) serve(t *testing.T) *httptest.Server {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		err := r.ParseForm()
		if err != nil {
			t.Error(err)
		}
		form := r.PostForm
		user, _, hasAuth := r.BasicAuth()
		if hasAuth && form.Get("client_id") == "" {
			form.Set("client_id", user)
		}
		f.mu.Lock()
		f.forms = append(f.forms, form)
		f.mu.Unlock()
		status, body := http.StatusOK, `{"access_token":"fresh","token_type":"bearer","refresh_token":"r2","expires_in":3600}`
		if f.answer != nil {
			status, body = f.answer(r.PostForm)
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_, err = fmt.Fprint(w, body)
		if err != nil {
			t.Error(err)
		}
	}))
	t.Cleanup(server.Close)
	return server
}

func freeRedirect(t *testing.T) string {
	t.Helper()
	var listen net.ListenConfig
	listener, err := listen.Listen(context.Background(), "tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	address := listener.Addr().String()
	err = listener.Close()
	if err != nil {
		t.Fatal(err)
	}
	return "http://" + address + "/oauth/callback"
}

func browserService(t *testing.T, tokenURL string) Service {
	t.Helper()
	return Service{
		Name: "cloudflare", Label: "Cloudflare", Flow: Browser, Scopes: []string{"account:read"},
		Endpoint: oauth2.Endpoint{AuthURL: "http://auth.invalid/auth", TokenURL: tokenURL},
		Redirect: freeRedirect(t),
	}
}

func browser(t *testing.T, answer func(back *url.URL, query url.Values) url.Values) (prompt Prompt, opened *[]string) {
	t.Helper()
	opened = new([]string)
	prompt = Prompt{
		Printf: func(string, ...any) {},
		Open: func(address string) {
			*opened = append(*opened, address)
			asked, err := url.Parse(address)
			if err != nil {
				t.Error(err)
				return
			}
			back, err := url.Parse(asked.Query().Get("redirect_uri"))
			if err != nil {
				t.Error(err)
				return
			}
			back.RawQuery = answer(back, asked.Query()).Encode()
			req, err := http.NewRequestWithContext(context.Background(), http.MethodGet, back.String(), http.NoBody)
			if err != nil {
				t.Error(err)
				return
			}
			resp, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Error(err)
				return
			}
			err = resp.Body.Close()
			if err != nil {
				t.Error(err)
			}
		},
	}
	return prompt, opened
}

func TestBrowserLoginExchangesTheCodeWithPKCE(t *testing.T) {
	t.Parallel()
	auth := &fakeAuthServer{}
	service := browserService(t, auth.serve(t).URL)
	prompt, opened := browser(t, func(_ *url.URL, query url.Values) url.Values {
		return url.Values{"code": {"the-code"}, "state": {query.Get("state")}}
	})
	tok, err := service.Login(context.Background(), "client-1", prompt)
	if err != nil {
		t.Fatal(err)
	}
	if tok.AccessToken != "fresh" || tok.RefreshToken != "r2" {
		t.Errorf("token = %+v", tok)
	}
	asked, err := url.Parse((*opened)[0])
	if err != nil {
		t.Fatal(err)
	}
	query := asked.Query()
	if query.Get("client_id") != "client-1" || query.Get("code_challenge_method") != "S256" || query.Get("redirect_uri") != service.Redirect {
		t.Errorf("consent address = %v", query)
	}
	form := auth.forms[0]
	if form.Get("code") != "the-code" || form.Get("client_id") != "client-1" || form.Get("grant_type") != "authorization_code" {
		t.Errorf("token request = %v", form)
	}
	sum := sha256.Sum256([]byte(form.Get("code_verifier")))
	if base64.RawURLEncoding.EncodeToString(sum[:]) != query.Get("code_challenge") {
		t.Error("the verifier sent with the code doesn't match the challenge sent to the consent page")
	}
}

func TestBrowserLoginRefusesAnswerForAnotherRequest(t *testing.T) {
	t.Parallel()
	auth := &fakeAuthServer{}
	service := browserService(t, auth.serve(t).URL)
	prompt, _ := browser(t, func(*url.URL, url.Values) url.Values {
		return url.Values{"code": {"the-code"}, "state": {"someone-else"}}
	})
	_, err := service.Login(context.Background(), "client-1", prompt)
	if !errors.Is(err, errState) {
		t.Errorf("err = %v", err)
	}
	if len(auth.forms) != 0 {
		t.Error("a code that came back for another request must not be exchanged")
	}
}

func TestBrowserLoginReportsARefusal(t *testing.T) {
	t.Parallel()
	auth := &fakeAuthServer{}
	service := browserService(t, auth.serve(t).URL)
	prompt, _ := browser(t, func(_ *url.URL, query url.Values) url.Values {
		return url.Values{"error": {"access_denied"}, "error_description": {"owner said no"}, "state": {query.Get("state")}}
	})
	_, err := service.Login(context.Background(), "client-1", prompt)
	if !errors.Is(err, errDenied) || !strings.Contains(err.Error(), "access_denied") {
		t.Errorf("err = %v", err)
	}
}

func TestTheCallbackPageShowsARefusalAsText(t *testing.T) {
	t.Parallel()
	service := browserService(t, (&fakeAuthServer{}).serve(t).URL)
	var page, kind string
	prompt := Prompt{
		Printf: func(string, ...any) {},
		Open: func(address string) {
			asked, err := url.Parse(address)
			if err != nil {
				t.Error(err)
				return
			}
			answer := url.Values{
				"error":             {`"><img src=x onerror=alert(1)>`},
				"error_description": {"</p><script>alert(1)</script>"},
				"state":             {asked.Query().Get("state")},
			}
			back := asked.Query().Get("redirect_uri") + "?" + answer.Encode()
			req, err := http.NewRequestWithContext(context.Background(), http.MethodGet, back, http.NoBody)
			if err != nil {
				t.Error(err)
				return
			}
			resp, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Error(err)
				return
			}
			body, err := io.ReadAll(resp.Body)
			if err != nil {
				t.Error(err)
			}
			err = resp.Body.Close()
			if err != nil {
				t.Error(err)
			}
			page, kind = string(body), resp.Header.Get("Content-Type")
		},
	}
	_, err := service.Login(context.Background(), "client-1", prompt)
	if !errors.Is(err, errDenied) {
		t.Errorf("err = %v", err)
	}
	if !strings.HasPrefix(kind, "text/html") || strings.Contains(page, "onerror") || strings.Contains(page, "alert(1)") ||
		!strings.Contains(page, "Cloudflare said no") {
		t.Errorf("the callback page (%s) repeats what the request carried, or misses the refusal:\n%s", kind, page)
	}
}

func TestBrowserLoginSaysWhenThePortIsBusy(t *testing.T) {
	t.Parallel()
	var listen net.ListenConfig
	listener, err := listen.Listen(context.Background(), "tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		closeErr := listener.Close()
		if closeErr != nil {
			t.Error(closeErr)
		}
	})
	service := browserService(t, "http://token.invalid")
	service.Redirect = "http://" + listener.Addr().String() + "/oauth/callback"
	_, err = service.Login(context.Background(), "client-1", Prompt{Printf: func(string, ...any) {}, Open: func(string) {}})
	if !errors.Is(err, errPortBusy) {
		t.Errorf("err = %v", err)
	}
}

func TestDeviceLoginShowsTheCodeAndWaitsForTheToken(t *testing.T) {
	t.Parallel()
	polls := 0
	var mu sync.Mutex
	auth := &fakeAuthServer{answer: func(form url.Values) (int, string) {
		mu.Lock()
		defer mu.Unlock()
		if form.Get("device_code") != "dev-1" {
			return http.StatusBadRequest, `{"error":"incorrect_device_code"}`
		}
		polls++
		if polls == 1 {
			return http.StatusOK, `{"error":"authorization_pending"}`
		}
		return http.StatusOK, `{"access_token":"gho_abc","token_type":"bearer"}`
	}}
	token := auth.serve(t)
	var devices []url.Values
	deviceServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		err := r.ParseForm()
		if err != nil {
			t.Error(err)
		}
		devices = append(devices, r.PostForm)
		w.Header().Set("Content-Type", "application/json")
		_, err = fmt.Fprint(w, `{"device_code":"dev-1","user_code":"ABCD-1234","verification_uri":"https://example.test/device","expires_in":600,"interval":1}`)
		if err != nil {
			t.Error(err)
		}
	}))
	t.Cleanup(deviceServer.Close)
	service := Service{
		Name: "gist", Label: "GitHub", Flow: Device, Scopes: []string{"gist"},
		Endpoint: oauth2.Endpoint{DeviceAuthURL: deviceServer.URL, TokenURL: token.URL},
	}
	var printed strings.Builder
	var opened []string
	tok, err := service.Login(context.Background(), "client-1", Prompt{
		Printf: func(format string, args ...any) { fmt.Fprintf(&printed, format, args...) },
		Open:   func(address string) { opened = append(opened, address) },
	})
	if err != nil {
		t.Fatal(err)
	}
	if tok.AccessToken != "gho_abc" {
		t.Errorf("token = %+v", tok)
	}
	if !strings.Contains(printed.String(), "ABCD-1234") || len(opened) != 1 || opened[0] != "https://example.test/device" {
		t.Errorf("the owner is shown the code (%q) and the page (%v)", printed.String(), opened)
	}
	if len(devices) != 1 || devices[0].Get("client_id") != "client-1" || devices[0].Get("scope") != "gist" {
		t.Errorf("device request = %v", devices)
	}
}

func TestDeviceLoginReportsAnEndpointThatRefuses(t *testing.T) {
	t.Parallel()
	deviceServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusBadRequest)
	}))
	t.Cleanup(deviceServer.Close)
	service := Service{Name: "gist", Label: "GitHub", Flow: Device, Endpoint: oauth2.Endpoint{DeviceAuthURL: deviceServer.URL}}
	_, err := service.Login(context.Background(), "client-1", Prompt{Printf: func(string, ...any) {}, Open: func(string) {}})
	if err == nil || !strings.Contains(err.Error(), "log in to GitHub") {
		t.Errorf("err = %v", err)
	}
}

func loginsIn(t *testing.T, builtin map[string]string, getenv func(string) string) (*Logins, config.Config) {
	t.Helper()
	cfg := config.Config{Home: t.TempDir()}
	return New(cfg, builtin, getenv), cfg
}

func TestAnEnvironmentTokenWins(t *testing.T) {
	t.Parallel()
	logins, _ := loginsIn(t, nil, envOf(map[string]string{"GH_TOKEN": "from-env"}))
	connected, err := logins.Connected(GitHub)
	if err != nil || !connected {
		t.Errorf("connected = %v, %v", connected, err)
	}
	got, err := logins.Tokens(GitHub).Token(context.Background())
	if err != nil || got != "from-env" {
		t.Errorf("token = %q, %v", got, err)
	}
	logins, _ = loginsIn(t, nil, envOf(map[string]string{"GITHUB_TOKEN": "first", "GH_TOKEN": "second"}))
	got, err = logins.Tokens(GitHub).Token(context.Background())
	if err != nil || got != "first" {
		t.Errorf("the first variable that is set wins: %q, %v", got, err)
	}
}

func TestWithoutATokenTheServiceIsNotConnected(t *testing.T) {
	t.Parallel()
	logins, _ := loginsIn(t, map[string]string{"gist": "client-1"}, noEnv)
	connected, err := logins.Connected(GitHub)
	if err != nil || connected {
		t.Errorf("connected = %v, %v", connected, err)
	}
	_, err = logins.Tokens(GitHub).Token(context.Background())
	if !errors.Is(err, ErrNotConnected) || !strings.Contains(err.Error(), "fusen connect gist") {
		t.Errorf("err = %v", err)
	}
}

func TestWithoutAClientTheServiceIsNotConnectedAndSaysWhy(t *testing.T) {
	t.Parallel()
	logins, _ := loginsIn(t, nil, noEnv)
	connected, err := logins.Connected(Cloudflare)
	if err != nil || connected {
		t.Errorf("connected = %v, %v", connected, err)
	}
	_, err = logins.Tokens(Cloudflare).Token(context.Background())
	if !errors.Is(err, ErrNoClient) {
		t.Errorf("err = %v", err)
	}
}

func TestATokenFromAnotherClientDoesNotCount(t *testing.T) {
	t.Parallel()
	logins, cfg := loginsIn(t, map[string]string{"gist": "old-client"}, noEnv)
	err := logins.Store.Save(GitHub, "old-client", &oauth2.Token{AccessToken: "t", Expiry: time.Now().Add(time.Hour)})
	if err != nil {
		t.Fatal(err)
	}
	connected, err := logins.Connected(GitHub)
	if err != nil || !connected {
		t.Fatalf("with the same client: %v, %v", connected, err)
	}
	err = cfg.SaveSettings(config.Settings{}.WithClient("gist", "new-client"))
	if err != nil {
		t.Fatal(err)
	}
	connected, err = logins.Connected(GitHub)
	if err != nil || connected {
		t.Errorf("after the client changed: %v, %v", connected, err)
	}
	_, err = logins.Tokens(GitHub).Token(context.Background())
	if !errors.Is(err, ErrNotConnected) {
		t.Errorf("err = %v", err)
	}
}

func TestAValidSavedTokenIsUsedAsItIs(t *testing.T) {
	t.Parallel()
	logins, _ := loginsIn(t, map[string]string{"gist": "c"}, noEnv)
	err := logins.Store.Save(GitHub, "c", &oauth2.Token{AccessToken: "saved", Expiry: time.Now().Add(time.Hour)})
	if err != nil {
		t.Fatal(err)
	}
	got, err := logins.Tokens(GitHub).Token(context.Background())
	if err != nil || got != "saved" {
		t.Errorf("token = %q, %v", got, err)
	}
}

func TestAnExpiredTokenIsRefreshedAndSaved(t *testing.T) {
	t.Parallel()
	auth := &fakeAuthServer{}
	service := Service{
		Name: "cloudflare", Label: "Cloudflare", Flow: Browser,
		Endpoint: oauth2.Endpoint{TokenURL: auth.serve(t).URL},
	}
	logins, _ := loginsIn(t, map[string]string{"cloudflare": "c"}, noEnv)
	expired := &oauth2.Token{AccessToken: "old", RefreshToken: "r1", Expiry: time.Now().Add(-time.Hour)}
	err := logins.Store.Save(service, "c", expired)
	if err != nil {
		t.Fatal(err)
	}
	got, err := logins.Tokens(service).Token(context.Background())
	if err != nil || got != "fresh" {
		t.Fatalf("token = %q, %v", got, err)
	}
	form := auth.forms[0]
	if form.Get("grant_type") != "refresh_token" || form.Get("refresh_token") != "r1" || form.Get("client_id") != "c" {
		t.Errorf("refresh request = %v", form)
	}
	again, err := logins.Tokens(service).Token(context.Background())
	if err != nil || again != "fresh" || len(auth.forms) != 1 {
		t.Errorf("the refreshed token was saved: %q, %v, %d requests", again, err, len(auth.forms))
	}
}

func TestAFailedRefreshSaysToLogInAgain(t *testing.T) {
	t.Parallel()
	auth := &fakeAuthServer{answer: func(url.Values) (int, string) {
		return http.StatusBadRequest, `{"error":"invalid_grant"}`
	}}
	service := Service{
		Name: "cloudflare", Label: "Cloudflare", Flow: Browser,
		Endpoint: oauth2.Endpoint{TokenURL: auth.serve(t).URL},
	}
	logins, _ := loginsIn(t, map[string]string{"cloudflare": "c"}, noEnv)
	err := logins.Store.Save(service, "c", &oauth2.Token{AccessToken: "old", RefreshToken: "r1", Expiry: time.Now().Add(-time.Hour)})
	if err != nil {
		t.Fatal(err)
	}
	_, err = logins.Tokens(service).Token(context.Background())
	if !errors.Is(err, errExpired) || !strings.Contains(err.Error(), "fusen connect cloudflare") {
		t.Errorf("err = %v", err)
	}
}

func TestStoreSavesForTheOwnerOnlyAndForgets(t *testing.T) {
	t.Parallel()
	file := t.TempDir() + "/credentials.json"
	store := NewStore(file)
	err := store.Save(GitHub, "c1", &oauth2.Token{AccessToken: "t1"})
	if err != nil {
		t.Fatal(err)
	}
	err = store.Save(Cloudflare, "c2", &oauth2.Token{AccessToken: "t2"})
	if err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(file)
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("the file holds tokens, so only its owner may read it: %v %v", info, err)
	}
	raw, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	var kept map[string]saved
	err = json.Unmarshal(raw, &kept)
	if err != nil || kept["gist"].ClientID != "c1" || kept["cloudflare"].Token.AccessToken != "t2" {
		t.Errorf("kept = %+v, %v", kept, err)
	}
	err = store.Forget(GitHub)
	if err != nil {
		t.Fatal(err)
	}
	all, err := store.load()
	if err != nil || len(all) != 1 || all["cloudflare"].ClientID != "c2" {
		t.Errorf("after forgetting one, the other stays: %+v, %v", all, err)
	}
	err = store.Forget(GitHub)
	if err != nil {
		t.Errorf("forgetting what isn't kept is fine: %v", err)
	}
}

func TestForgettingWithoutAFileIsFine(t *testing.T) {
	t.Parallel()
	store := NewStore(t.TempDir() + "/credentials.json")
	err := store.Forget(GitHub)
	if err != nil {
		t.Error(err)
	}
	_, err = os.Stat(store.file)
	if !errors.Is(err, os.ErrNotExist) {
		t.Errorf("nothing was kept, so nothing is written: %v", err)
	}
}

func TestAnUnreadableCredentialsFileIsReported(t *testing.T) {
	t.Parallel()
	file := t.TempDir() + "/credentials.json"
	err := os.WriteFile(file, []byte("{broken"), 0o600)
	if err != nil {
		t.Fatal(err)
	}
	err = NewStore(file).Save(GitHub, "c", &oauth2.Token{AccessToken: "t"})
	_, syntax := errors.AsType[*json.SyntaxError](err)
	if !syntax {
		t.Errorf("err = %v", err)
	}
}

func TestTheCallbackPageLooksLikeFusensOtherNotices(t *testing.T) {
	t.Parallel()
	service := Service{Name: "cloudflare", Label: "Cloudflare"}
	cases := []struct {
		err  error
		want []string
	}{
		{nil, []string{"<h1>Logged in to Cloudflare</h1>", "You can close this tab."}},
		{fmt.Errorf("%w: access_denied", errDenied), []string{"<h1>Couldn&#39;t log in to Cloudflare</h1>", "Cloudflare said no", "Run fusen connect cloudflare again"}},
		{errState, []string{"<h1>Couldn&#39;t log in to Cloudflare</h1>", "old or was opened twice"}},
	}
	for _, c := range cases {
		page := string(service.callbackPage(c.err))
		for _, want := range append(c.want, `class="note"`, "--card:") {
			if !strings.Contains(page, want) {
				t.Errorf("the page for %+v is missing %q", c.err, want)
			}
		}
		if strings.Contains(page, "See how fusen works") || strings.Contains(page, "{{") {
			t.Errorf("the page for %+v has the site pitch or an unfilled slot", c.err)
		}
	}
}
