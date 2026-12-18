// Package login signs fusen in to Cloudflare and GitHub with OAuth and keeps their tokens.
package login

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"time"

	"golang.org/x/oauth2"
	"golang.org/x/oauth2/endpoints"

	"github.com/souvikinator/fusen/internal/token"
	"github.com/souvikinator/fusen/web"
)

// Flow is how a service logs the owner in.
type Flow int

const (
	// Browser opens the service's consent page and receives the answer on a localhost callback.
	Browser Flow = iota
	// Device shows a short code the owner types on the service's own site.
	Device
)

// Service is a place fusen logs in to.
type Service struct {
	Name     string
	Label    string
	Endpoint oauth2.Endpoint
	Scopes   []string
	Flow     Flow
	Redirect string
	TokenEnv []string
}

// Cloudflare deploys the Worker.
var Cloudflare = Service{
	Name:  "cloudflare",
	Label: "Cloudflare",
	Endpoint: oauth2.Endpoint{
		AuthURL:  "https://dash.cloudflare.com/oauth2/auth",
		TokenURL: "https://dash.cloudflare.com/oauth2/token",
	},
	// Workers Editor cannot upload scripts, so this needs workers-scripts.admin.
	Scopes:   []string{"workers-scripts.admin", "account-settings.read", "memberships.read", "user-details.read", "offline_access"},
	Flow:     Browser,
	Redirect: Callback,
	TokenEnv: []string{"CLOUDFLARE_API_TOKEN"},
}

// GitHub publishes gists.
var GitHub = Service{
	Name:     "gist",
	Label:    "GitHub",
	Endpoint: endpoints.GitHub,
	Scopes:   []string{"gist"},
	Flow:     Device,
	TokenEnv: []string{"GITHUB_TOKEN", "GH_TOKEN"},
}

// Services are every service fusen logs in to.
var Services = []Service{Cloudflare, GitHub}

// Callback is the redirect address a Cloudflare OAuth client must register.
const Callback = "http://localhost:8976/oauth/callback"

const loginTimeout = 10 * time.Minute

var (
	// ErrNoClient means this build has no OAuth client for the service and none was chosen.
	ErrNoClient = errors.New("no OAuth client")
	errState    = errors.New("the login came back for another request: try again")
	errDenied   = errors.New("the login was refused")
	errPortBusy = errors.New("the port the login comes back to is busy: close whatever uses it " +
		"(another login, perhaps) and try again")
)

// ClientID is the chosen client ID, else the built-in one.
func (s Service) ClientID(chosen, builtin string) (string, error) {
	id := cmp.Or(chosen, builtin)
	if id == "" {
		return "", fmt.Errorf("%w for %s in this build: create one and run `fusen connect %s --client-id <id>`",
			ErrNoClient, s.Label, s.Name)
	}
	return id, nil
}

func (s Service) config(clientID string) *oauth2.Config {
	endpoint := s.Endpoint
	endpoint.AuthStyle = oauth2.AuthStyleInParams // Public client: no secret for Basic auth.
	return &oauth2.Config{ClientID: clientID, Endpoint: endpoint, Scopes: s.Scopes, RedirectURL: s.Redirect}
}

// Prompt is how a login talks to the owner.
type Prompt struct {
	Printf func(format string, args ...any)
	Open   func(address string)
}

// Login logs the owner in to the service and returns the token.
func (s Service) Login(ctx context.Context, clientID string, prompt Prompt) (*oauth2.Token, error) {
	ctx, cancel := context.WithTimeout(ctx, loginTimeout)
	defer cancel()
	var tok *oauth2.Token
	var err error
	switch s.Flow {
	case Device:
		tok, err = s.device(ctx, clientID, prompt)
	default:
		tok, err = s.browser(ctx, clientID, prompt)
	}
	if err != nil {
		return nil, fmt.Errorf("log in to %s: %w", s.Label, err)
	}
	return tok, nil
}

func (s Service) device(ctx context.Context, clientID string, prompt Prompt) (*oauth2.Token, error) {
	cfg := s.config(clientID)
	code, err := cfg.DeviceAuth(ctx)
	if err != nil {
		return nil, fmt.Errorf("ask for a code: %w", err)
	}
	prompt.Printf("To log in to %s, enter the code %s at %s\n", s.Label, code.UserCode, code.VerificationURI)
	prompt.Open(code.VerificationURI)
	tok, err := cfg.DeviceAccessToken(ctx, code)
	if err != nil {
		return nil, fmt.Errorf("wait for the code: %w", err)
	}
	return tok, nil
}

type callback struct {
	code string
	err  error
}

func (s Service) browser(ctx context.Context, clientID string, prompt Prompt) (*oauth2.Token, error) {
	back, err := url.Parse(s.Redirect)
	if err != nil {
		return nil, fmt.Errorf("read the login's redirect address: %w", err)
	}
	var listen net.ListenConfig
	listener, err := listen.Listen(ctx, "tcp", back.Host)
	if err != nil {
		return nil, fmt.Errorf("%w (%s): %w", errPortBusy, back.Host, err)
	}
	cfg := s.config(clientID)
	verifier, state := oauth2.GenerateVerifier(), token.New()
	answers := make(chan callback, 1)
	mux := http.NewServeMux()
	mux.HandleFunc(back.Path, func(w http.ResponseWriter, r *http.Request) {
		answer := readCallback(r, state)
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		if answer.err != nil {
			w.WriteHeader(http.StatusBadRequest)
		}
		_, _ = w.Write(s.callbackPage(answer.err))
		select {
		case answers <- answer:
		default:
		}
	})
	server := &http.Server{Handler: mux, ReadHeaderTimeout: 10 * time.Second}
	served := make(chan error, 1)
	go func() { served <- server.Serve(listener) }()
	defer func() { _ = server.Close() }()
	address := cfg.AuthCodeURL(state, oauth2.S256ChallengeOption(verifier))
	prompt.Printf("Opening your browser to log in to %s. If it doesn't open, go to:\n  %s\n", s.Label, address)
	prompt.Open(address)
	select {
	case <-ctx.Done():
		return nil, fmt.Errorf("wait for the browser: %w", ctx.Err())
	case err := <-served:
		return nil, err
	case answer := <-answers:
		if answer.err != nil {
			return nil, answer.err
		}
		tok, err := cfg.Exchange(ctx, answer.code, oauth2.VerifierOption(verifier))
		if err != nil {
			return nil, fmt.Errorf("trade the code for a token: %w", err)
		}
		return tok, nil
	}
}

// callbackPage words each outcome itself: the request's error text never reaches the page.
func (s Service) callbackPage(err error) []byte {
	again := " Run fusen connect " + s.Name + " again in your terminal."
	switch {
	case err == nil:
		return web.Notice("", "Logged in to "+s.Label, "You can close this tab. fusen finishes the setup in your terminal.")
	case errors.Is(err, errDenied):
		return web.Notice("", "Couldn't log in to "+s.Label, s.Label+" said no, so fusen has no access."+again)
	default:
		return web.Notice("", "Couldn't log in to "+s.Label, "This login link is old or was opened twice."+again)
	}
}

func readCallback(r *http.Request, state string) callback {
	query := r.URL.Query()
	if query.Get("state") != state {
		return callback{err: errState}
	}
	refused := query.Get("error")
	if refused != "" {
		return callback{err: fmt.Errorf("%w: %s %s", errDenied, refused, query.Get("error_description"))}
	}
	return callback{code: query.Get("code")}
}
