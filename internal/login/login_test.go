package login

import (
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"maps"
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

// consent serves a consent address that answers as a service does before anyone logs in: a redirect to its login
// page, or, when refusal is set, to its error page with that OAuth error.
func consent(t *testing.T, refusal url.Values) string {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		next := "/login?login_challenge=c1"
		if refusal != nil {
			next = "/oauth/error?" + refusal.Encode()
		}
		http.Redirect(w, r, next, http.StatusFound)
	}))
	t.Cleanup(server.Close)
	return server.URL + "/auth"
}

func browserService(t *testing.T, tokenURL string) Service {
	t.Helper()
	return Service{
		Name: "cloudflare", Label: "Cloudflare", Flow: Browser, Scopes: []string{"account:read"},
		Endpoint: oauth2.Endpoint{AuthURL: consent(t, nil), TokenURL: tokenURL},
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

func TestBrowserLoginStopsBeforeTheBrowserForAClientTheServiceDoesNotKnow(t *testing.T) {
	t.Parallel()
	service := browserService(t, (&fakeAuthServer{}).serve(t).URL)
	service.Endpoint.AuthURL = consent(t, url.Values{
		"error": {"invalid_client"}, "error_description": {"The requested OAuth 2.0 Client does not exist."},
	})
	prompt, opened := browser(t, func(*url.URL, url.Values) url.Values { return nil })
	_, err := service.Login(context.Background(), "not-a-client", prompt)
	if !errors.Is(err, errUnknownClient) || !strings.Contains(err.Error(), "unknown OAuth client not-a-client") ||
		!strings.Contains(err.Error(), "fusen connect cloudflare --client-id") {
		t.Errorf("err = %v", err)
	}
	if len(*opened) != 0 {
		t.Errorf("the browser opened a login that can't work: %v", *opened)
	}
}

func TestBrowserLoginStopsBeforeTheBrowserWhenTheServiceRefusesTheRequest(t *testing.T) {
	t.Parallel()
	service := browserService(t, (&fakeAuthServer{}).serve(t).URL)
	service.Endpoint.AuthURL = consent(t, url.Values{
		"error":             {"invalid_request"},
		"error_description": {"The 'redirect_uri' parameter does not match any of the OAuth 2.0 Client's pre-registered redirect urls."},
	})
	prompt, opened := browser(t, func(*url.URL, url.Values) url.Values { return nil })
	_, err := service.Login(context.Background(), "client-1", prompt)
	if !errors.Is(err, errDenied) || !strings.Contains(err.Error(), "invalid_request") || !strings.Contains(err.Error(), "redirect_uri") {
		t.Errorf("err = %v", err)
	}
	if len(*opened) != 0 {
		t.Errorf("the browser opened a login that can't work: %v", *opened)
	}
}

// shown is what a browser got from the callback address.
type shown struct {
	status int
	page   string
	err    error
}

func fetchPage(address string) shown {
	req, err := http.NewRequestWithContext(context.Background(), http.MethodGet, address, http.NoBody)
	if err != nil {
		return shown{err: err}
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return shown{err: err}
	}
	page, err := io.ReadAll(resp.Body)
	return shown{status: resp.StatusCode, page: string(page), err: errors.Join(err, resp.Body.Close())}
}

func TestTheBrowserShowsHowTheLoginWent(t *testing.T) {
	t.Parallel()
	markup := url.Values{"error": {`"><img src=x onerror=alert(1)>`}, "error_description": {"</p><script>alert(1)</script>"}}
	cases := map[string]struct {
		answer        url.Values
		state         string
		ends          error
		status        int
		heading, line string
	}{
		"logged in": {
			answer: url.Values{"code": {"the-code"}}, status: http.StatusOK,
			heading: "Logged in to Cloudflare", line: "You can close this tab.",
		},
		"refused, with markup in the reason": {
			answer: markup, ends: errDenied, status: http.StatusBadRequest,
			heading: "Couldn't log in to Cloudflare", line: "Cloudflare didn't give fusen access. To try again, run fusen connect cloudflare",
		},
		"an answer to another login": {
			answer: url.Values{"code": {"the-code"}}, state: "someone-else", ends: errState, status: http.StatusBadRequest,
			heading: "Couldn't log in to Cloudflare", line: "This link belongs to an earlier login. To try again, run fusen connect cloudflare",
		},
	}
	for name, c := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			service := browserService(t, (&fakeAuthServer{}).serve(t).URL)
			got := make(chan shown, 1)
			prompt := Prompt{Printf: func(string, ...any) {}, Open: func(address string) {
				asked, err := url.Parse(address)
				if err != nil {
					t.Error(err)
				}
				query := maps.Clone(c.answer)
				query.Set("state", cmp.Or(c.state, asked.Query().Get("state")))
				// Like a real browser, it loads the page while the login goes on, and may end.
				go func() { got <- fetchPage(service.Redirect + "?" + query.Encode()) }()
			}}
			_, err := service.Login(context.Background(), "client-1", prompt)
			if !errors.Is(err, c.ends) {
				t.Fatalf("the login ended with %v, not %v", err, c.ends)
			}
			result := <-got
			if result.err != nil || result.status != c.status || !strings.HasSuffix(strings.TrimSpace(result.page), "</html>") {
				t.Fatalf("the page didn't arrive whole: status %d, %v\n%s", result.status, result.err, result.page)
			}
			text := html.UnescapeString(result.page)
			if !strings.Contains(text, "<h1>"+c.heading+"</h1>") || !strings.Contains(text, c.line) {
				t.Errorf("the page doesn't say %q and %q:\n%s", c.heading, c.line, result.page)
			}
			if strings.Contains(text, "alert(1)") || strings.Contains(text, "See how fusen works") || strings.Contains(text, "{{") {
				t.Errorf("the page has the request's text, fusen's pitch or an empty slot:\n%s", result.page)
			}
		})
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
	if err == nil || !strings.Contains(err.Error(), "log in to GitHub") || errors.Is(err, errUnknownClient) {
		t.Errorf("err = %v", err)
	}
}

func TestDeviceLoginSaysWhenTheServiceDoesNotKnowTheClient(t *testing.T) {
	t.Parallel()
	deviceServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusNotFound)
		_, err := fmt.Fprint(w, `{"error":"Not Found"}`)
		if err != nil {
			t.Error(err)
		}
	}))
	t.Cleanup(deviceServer.Close)
	service := Service{Name: "gist", Label: "GitHub", Flow: Device, Endpoint: oauth2.Endpoint{DeviceAuthURL: deviceServer.URL}}
	var opened []string
	_, err := service.Login(context.Background(), "not-a-client", Prompt{
		Printf: func(string, ...any) {}, Open: func(address string) { opened = append(opened, address) },
	})
	if !errors.Is(err, errUnknownClient) || !strings.Contains(err.Error(), "unknown OAuth client not-a-client") ||
		!strings.Contains(err.Error(), "fusen connect gist --client-id") {
		t.Errorf("err = %v", err)
	}
	if len(opened) != 0 {
		t.Errorf("no code to type, so no page to open: %v", opened)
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
	if !errors.Is(err, ErrExpired) || !strings.Contains(err.Error(), "invalid_grant") || !strings.Contains(err.Error(), "fusen connect cloudflare") {
		t.Errorf("err = %v", err)
	}
}

// expiredLogin saves an expired login from client c and asks for its token, with the token endpoint answering refresh.
func expiredLogin(t *testing.T, refresh func(url.Values) (int, string), saved *oauth2.Token) error {
	t.Helper()
	auth := &fakeAuthServer{answer: refresh}
	service := Service{Name: "gist", Label: "GitHub", Flow: Device, Endpoint: oauth2.Endpoint{TokenURL: auth.serve(t).URL}}
	logins, _ := loginsIn(t, map[string]string{"gist": "c"}, noEnv)
	err := logins.Store.Save(service, "c", saved)
	if err != nil {
		t.Fatal(err)
	}
	_, err = logins.Tokens(service).Token(context.Background())
	return err
}

func TestARefusalSentWithStatus200IsAnExpiredLogin(t *testing.T) {
	t.Parallel()
	err := expiredLogin(t, func(url.Values) (int, string) { return http.StatusOK, `{"error":"bad_refresh_token"}` },
		&oauth2.Token{AccessToken: "old", RefreshToken: "r1", Expiry: time.Now().Add(-time.Hour)})
	want := "GitHub login expired: it wasn't renewed (bad_refresh_token); run `fusen connect gist` to log in again"
	var answer *oauth2.RetrieveError
	if !errors.Is(err, ErrExpired) || !errors.As(err, &answer) || err.Error() != want {
		t.Errorf("err = %v, want %s", err, want)
	}
}

func TestAServiceThatIsDownIsNotAnExpiredLogin(t *testing.T) {
	t.Parallel()
	err := expiredLogin(t, func(url.Values) (int, string) { return http.StatusServiceUnavailable, `{}` },
		&oauth2.Token{AccessToken: "old", RefreshToken: "r1", Expiry: time.Now().Add(-time.Hour)})
	if err == nil || errors.Is(err, ErrExpired) || !strings.Contains(err.Error(), "renew the GitHub login") {
		t.Errorf("err = %v", err)
	}
}

func TestAnExpiredLoginThatCannotBeRenewedSaysToLogInAgain(t *testing.T) {
	t.Parallel()
	err := expiredLogin(t, func(url.Values) (int, string) {
		t.Error("a login without a refresh token can't be renewed, so fusen doesn't ask")
		return http.StatusBadRequest, `{"error":"invalid_request"}`
	}, &oauth2.Token{AccessToken: "old", Expiry: time.Now().Add(-time.Hour)})
	if !errors.Is(err, ErrExpired) || !strings.Contains(err.Error(), "fusen connect gist") {
		t.Errorf("err = %v", err)
	}
}

func TestARefusedTokenSaysWhatToChange(t *testing.T) {
	t.Parallel()
	fromEnv, _ := loginsIn(t, nil, envOf(map[string]string{"GH_TOKEN": "t"}))
	err := fromEnv.Tokens(GitHub).Refused()
	if errors.Is(err, ErrExpired) || !strings.Contains(err.Error(), "GH_TOKEN") {
		t.Errorf("a token from the environment isn't replaced by a login: %v", err)
	}
	saved, _ := loginsIn(t, nil, noEnv)
	err = saved.Tokens(GitHub).Refused()
	if !errors.Is(err, ErrExpired) || !strings.Contains(err.Error(), "fusen connect gist") {
		t.Errorf("a saved login: %v", err)
	}
}

func TestARefreshThatCannotReachTheServiceIsNotAnExpiredLogin(t *testing.T) {
	t.Parallel()
	gone := httptest.NewServer(http.NotFoundHandler())
	gone.Close()
	service := Service{Name: "cloudflare", Label: "Cloudflare", Flow: Browser, Endpoint: oauth2.Endpoint{TokenURL: gone.URL}}
	logins, _ := loginsIn(t, map[string]string{"cloudflare": "c"}, noEnv)
	err := logins.Store.Save(service, "c", &oauth2.Token{AccessToken: "old", RefreshToken: "r1", Expiry: time.Now().Add(-time.Hour)})
	if err != nil {
		t.Fatal(err)
	}
	_, err = logins.Tokens(service).Token(context.Background())
	if err == nil || errors.Is(err, ErrExpired) || !strings.Contains(err.Error(), "renew the Cloudflare login") {
		t.Errorf("err = %v", err)
	}
	has, err := logins.Store.Has(service, "c")
	if err != nil || !has {
		t.Errorf("the saved login is kept: %v, %v", has, err)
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
