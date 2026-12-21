package cli

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"golang.org/x/oauth2"

	"github.com/souvikinator/fusen/internal/config"
	"github.com/souvikinator/fusen/internal/login"
)

type loginWorld struct {
	a   *app
	cfg config.Config
	out *bytes.Buffer
}

func newLoginWorld(t *testing.T, builtin, vars map[string]string) *loginWorld {
	t.Helper()
	cfg := config.Config{Home: t.TempDir()}
	var out bytes.Buffer
	getenv := func(name string) string { return vars[name] }
	a := &app{
		cfg:    cfg,
		env:    Env{Stdout: &out, Getenv: getenv},
		logins: login.New(cfg, builtin, getenv),
	}
	return &loginWorld{a: a, cfg: cfg, out: &out}
}

func (w *loginWorld) client(t *testing.T, service login.Service) string {
	t.Helper()
	settings, err := w.cfg.LoadSettings()
	if err != nil {
		t.Fatal(err)
	}
	return settings.Clients[service.Name]
}

func TestClientIDFlagSavesTheClientToTheSettings(t *testing.T) {
	t.Parallel()
	w := newLoginWorld(t, nil, nil)
	err := w.a.chooseClient(login.Cloudflare, "my-client")
	if err != nil {
		t.Fatal(err)
	}
	got := w.client(t, login.Cloudflare)
	if got != "my-client" {
		t.Errorf("saved client = %q", got)
	}
	if !strings.Contains(w.out.String(), "my-client") {
		t.Errorf("the owner is told: %q", w.out)
	}
	id, err := w.a.logins.ClientID(login.Cloudflare)
	if err != nil || id != "my-client" {
		t.Errorf("the login now uses %q, %v", id, err)
	}
}

func TestClientIDDefaultGoesBackToTheBuiltInClient(t *testing.T) {
	t.Parallel()
	w := newLoginWorld(t, map[string]string{"cloudflare": "builtin"}, nil)
	err := w.a.chooseClient(login.Cloudflare, "my-client")
	if err != nil {
		t.Fatal(err)
	}
	w.out.Reset()
	err = w.a.chooseClient(login.Cloudflare, defaultClient)
	if err != nil {
		t.Fatal(err)
	}
	got := w.client(t, login.Cloudflare)
	if got != "" {
		t.Errorf("the chosen client should be cleared: %q", got)
	}
	if !strings.Contains(w.out.String(), "fusen's own OAuth client again") {
		t.Errorf("the owner is told: %q", w.out)
	}
	id, err := w.a.logins.ClientID(login.Cloudflare)
	if err != nil || id != "builtin" {
		t.Errorf("the login now uses %q, %v", id, err)
	}
}

func TestClientIDLeavesOtherServicesAlone(t *testing.T) {
	t.Parallel()
	w := newLoginWorld(t, nil, nil)
	err := w.a.chooseClient(login.GitHub, "gh-client")
	if err != nil {
		t.Fatal(err)
	}
	err = w.a.chooseClient(login.Cloudflare, "cf-client")
	if err != nil {
		t.Fatal(err)
	}
	err = w.a.chooseClient(login.Cloudflare, defaultClient)
	if err != nil {
		t.Fatal(err)
	}
	got := w.client(t, login.GitHub)
	if got != "gh-client" {
		t.Errorf("GitHub's client = %q", got)
	}
}

func TestTheSameClientIDIsNotWrittenAgain(t *testing.T) {
	t.Parallel()
	w := newLoginWorld(t, nil, nil)
	err := w.a.chooseClient(login.Cloudflare, "my-client")
	if err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(w.cfg.Home, "settings.json")
	past := time.Now().Add(-time.Hour).Truncate(time.Second)
	err = os.Chtimes(file, past, past)
	if err != nil {
		t.Fatal(err)
	}
	w.out.Reset()
	for _, same := range []string{"my-client", ""} {
		err = w.a.chooseClient(login.Cloudflare, same)
		if err != nil {
			t.Fatal(err)
		}
	}
	info, err := os.Stat(file)
	if err != nil || !info.ModTime().Equal(past) || w.out.Len() != 0 {
		t.Errorf("nothing changed, so nothing is written or said: %v %v %q", info, err, w.out)
	}
}

func unused(t *testing.T) func(context.Context) error {
	t.Helper()
	return func(context.Context) error {
		t.Error("the login was used, but there was none")
		return nil
	}
}

func (w *loginWorld) saveLogin(t *testing.T, service login.Service, clientID, access string) {
	t.Helper()
	err := w.a.logins.Store.Save(service, clientID, &oauth2.Token{AccessToken: access, Expiry: time.Now().Add(time.Hour)})
	if err != nil {
		t.Fatal(err)
	}
}

// deviceService is a GitHub-like service on fake servers whose device login gives the token access.
func deviceService(t *testing.T, access string) login.Service {
	t.Helper()
	answer := func(body string) *httptest.Server {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			_, err := fmt.Fprint(w, body)
			if err != nil {
				t.Error(err)
			}
		}))
		t.Cleanup(server.Close)
		return server
	}
	device := answer(`{"device_code":"d1","user_code":"ABCD-1234","verification_uri":"https://example.test/device","expires_in":600,"interval":1}`)
	tokens := answer(`{"access_token":"` + access + `","token_type":"bearer"}`)
	return login.Service{
		Name: "gist", Label: "GitHub", Flow: login.Device, TokenEnv: []string{"GITHUB_TOKEN"},
		Endpoint: oauth2.Endpoint{DeviceAuthURL: device.URL, TokenURL: tokens.URL},
	}
}

func TestSignInSkipsTheLoginWhenATokenIsInTheEnvironment(t *testing.T) {
	t.Parallel()
	w := newLoginWorld(t, nil, map[string]string{"CLOUDFLARE_API_TOKEN": "from-env"})
	var got string
	err := w.a.signIn(context.Background(), login.Cloudflare, "", func(ctx context.Context) error {
		var tokenErr error
		got, tokenErr = w.a.logins.Tokens(login.Cloudflare).Token(ctx)
		return tokenErr
	})
	if err != nil || got != "from-env" {
		t.Errorf("token = %q, %v", got, err)
	}
	if w.out.Len() != 0 {
		t.Errorf("no login should have started: %q", w.out)
	}
}

func TestSignInDoesNotLogInAgainForARefusedEnvironmentToken(t *testing.T) {
	t.Parallel()
	w := newLoginWorld(t, nil, map[string]string{"GITHUB_TOKEN": "revoked"})
	uses := 0
	err := w.a.signIn(context.Background(), login.GitHub, "", func(context.Context) error {
		uses++
		return fmt.Errorf("GitHub: %w", login.ErrExpired)
	})
	if !errors.Is(err, login.ErrExpired) || uses != 1 || w.out.Len() != 0 {
		t.Errorf("a login can't replace the token in GITHUB_TOKEN: %v, %d uses, %q", err, uses, w.out)
	}
}

func TestSignInRefusesAClientWhileATokenIsInTheEnvironment(t *testing.T) {
	t.Parallel()
	w := newLoginWorld(t, nil, map[string]string{"GITHUB_TOKEN": "from-env"})
	err := w.a.chooseClient(login.GitHub, "mine")
	if err != nil {
		t.Fatal(err)
	}
	for _, chosen := range []string{"Ov23mistyped", defaultClient} {
		err = w.a.signIn(context.Background(), login.GitHub, chosen, unused(t))
		if !errors.Is(err, errClientWithToken) || !strings.Contains(err.Error(), "GITHUB_TOKEN") {
			t.Errorf("--client-id %s: %v", chosen, err)
		}
		got := w.client(t, login.GitHub)
		if got != "mine" {
			t.Errorf("--client-id %s left the chosen client alone: %q", chosen, got)
		}
	}
}

func TestSignInWithoutATerminalOrATokenSaysToSetOne(t *testing.T) {
	t.Parallel()
	w := newLoginWorld(t, map[string]string{"cloudflare": "builtin"}, nil)
	err := w.a.signIn(context.Background(), login.Cloudflare, "", unused(t))
	if !errors.Is(err, errNoLogin) || !strings.Contains(err.Error(), "CLOUDFLARE_API_TOKEN") {
		t.Errorf("err = %v", err)
	}
	if w.out.Len() != 0 {
		t.Errorf("no login should have started: %q", w.out)
	}
}

func TestSignInKeepsANewClientOnlyOnceALoginWorks(t *testing.T) {
	t.Parallel()
	w := newLoginWorld(t, nil, nil)
	err := w.a.signIn(context.Background(), login.GitHub, "my-client", unused(t))
	if !errors.Is(err, errNoLogin) || !strings.Contains(err.Error(), "GITHUB_TOKEN") {
		t.Errorf("err = %v", err)
	}
	got := w.client(t, login.GitHub)
	if got != "" {
		t.Errorf("no login came through %q, yet it was kept", got)
	}
}

func TestSignInWithDefaultInABuildWithoutClientsKeepsTheChosenOne(t *testing.T) {
	t.Parallel()
	w := newLoginWorld(t, nil, nil)
	err := w.a.chooseClient(login.GitHub, "mine")
	if err != nil {
		t.Fatal(err)
	}
	w.out.Reset()
	err = w.a.signIn(context.Background(), login.GitHub, defaultClient, unused(t))
	if !errors.Is(err, login.ErrNoClient) || !strings.Contains(err.Error(), "--client-id") {
		t.Errorf("err = %v", err)
	}
	got := w.client(t, login.GitHub)
	if got != "mine" || w.out.Len() != 0 {
		t.Errorf("the chosen client stays, and nothing is said about a switch: %q, %q", got, w.out)
	}
}

func TestSignInUsesTheSavedLoginFromTheChosenClient(t *testing.T) {
	t.Parallel()
	w := newLoginWorld(t, nil, nil)
	err := w.a.chooseClient(login.GitHub, "first")
	if err != nil {
		t.Fatal(err)
	}
	w.saveLogin(t, login.GitHub, "second", "from-second")
	var got string
	err = w.a.signIn(context.Background(), login.GitHub, "second", func(ctx context.Context) error {
		var tokenErr error
		got, tokenErr = w.a.logins.Tokens(login.GitHub).Token(ctx)
		return tokenErr
	})
	if err != nil || got != "from-second" {
		t.Errorf("token = %q, %v", got, err)
	}
	client := w.client(t, login.GitHub)
	if client != "second" {
		t.Errorf("saved client = %q", client)
	}
}

func TestSignInLogsInAgainWhenTheServiceNoLongerTakesTheSavedLogin(t *testing.T) {
	t.Parallel()
	service := deviceService(t, "gho_new")
	w := newLoginWorld(t, nil, map[string]string{"FUSEN_NO_BROWSER": "1"})
	w.a.env.StdinIsTerminal, w.a.env.StdoutIsTerminal = true, true
	err := w.a.chooseClient(service, "c1")
	if err != nil {
		t.Fatal(err)
	}
	w.saveLogin(t, service, "c1", "gho_old")
	w.out.Reset()
	var used []string
	err = w.a.signIn(context.Background(), service, "", func(ctx context.Context) error {
		got, tokenErr := w.a.logins.Tokens(service).Token(ctx)
		if tokenErr != nil {
			return tokenErr
		}
		used = append(used, got)
		if got == "gho_old" {
			return fmt.Errorf("GitHub: %w", login.ErrExpired)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(used, []string{"gho_old", "gho_new"}) {
		t.Errorf("tokens used = %v", used)
	}
	if !strings.Contains(w.out.String(), "The saved GitHub login no longer works") || !strings.Contains(w.out.String(), "ABCD-1234") {
		t.Errorf("the owner is told: %q", w.out)
	}
}

func TestSignInReportsOtherErrorsWithoutLoggingInAgain(t *testing.T) {
	t.Parallel()
	w := newLoginWorld(t, nil, nil)
	err := w.a.chooseClient(login.GitHub, "c1")
	if err != nil {
		t.Fatal(err)
	}
	w.saveLogin(t, login.GitHub, "c1", "saved")
	w.out.Reset()
	down := errors.New("GitHub is down")
	uses := 0
	err = w.a.signIn(context.Background(), login.GitHub, "", func(context.Context) error {
		uses++
		return down
	})
	if !errors.Is(err, down) || uses != 1 || w.out.Len() != 0 {
		t.Errorf("err = %v, %d uses, %q", err, uses, w.out)
	}
}

func TestSignInWithoutAnyClientSaysHowToChooseOne(t *testing.T) {
	t.Parallel()
	w := newLoginWorld(t, nil, nil)
	err := w.a.signIn(context.Background(), login.Cloudflare, "", unused(t))
	if !errors.Is(err, login.ErrNoClient) || !strings.Contains(err.Error(), "--client-id") {
		t.Errorf("err = %v", err)
	}
}
