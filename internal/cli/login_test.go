package cli

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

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

func TestSignInSkipsTheLoginWhenATokenIsInTheEnvironment(t *testing.T) {
	t.Parallel()
	w := newLoginWorld(t, nil, map[string]string{"CLOUDFLARE_API_TOKEN": "from-env"})
	tokens, err := w.a.signIn(context.Background(), login.Cloudflare, "")
	if err != nil {
		t.Fatal(err)
	}
	got, err := tokens.Token(context.Background())
	if err != nil || got != "from-env" {
		t.Errorf("token = %q, %v", got, err)
	}
	if w.out.Len() != 0 {
		t.Errorf("no login should have started: %q", w.out)
	}
}

func TestSignInWithoutATerminalOrATokenSaysToSetOne(t *testing.T) {
	t.Parallel()
	w := newLoginWorld(t, map[string]string{"cloudflare": "builtin"}, nil)
	_, err := w.a.signIn(context.Background(), login.Cloudflare, "")
	if !errors.Is(err, errNoLogin) || !strings.Contains(err.Error(), "CLOUDFLARE_API_TOKEN") {
		t.Errorf("err = %v", err)
	}
	if w.out.Len() != 0 {
		t.Errorf("no login should have started: %q", w.out)
	}
}

func TestSignInSavesTheClientBeforeItChecksTheLogin(t *testing.T) {
	t.Parallel()
	w := newLoginWorld(t, nil, nil)
	_, err := w.a.signIn(context.Background(), login.GitHub, "my-client")
	if !errors.Is(err, errNoLogin) || !strings.Contains(err.Error(), "GITHUB_TOKEN") {
		t.Errorf("err = %v", err)
	}
	got := w.client(t, login.GitHub)
	if got != "my-client" {
		t.Errorf("saved client = %q", got)
	}
}

func TestSignInWithoutAnyClientSaysHowToChooseOne(t *testing.T) {
	t.Parallel()
	w := newLoginWorld(t, nil, nil)
	_, err := w.a.signIn(context.Background(), login.Cloudflare, "")
	if !errors.Is(err, login.ErrNoClient) || !strings.Contains(err.Error(), "--client-id") {
		t.Errorf("err = %v", err)
	}
}
