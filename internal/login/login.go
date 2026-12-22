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
	"strconv"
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

// Callback is the redirect address a Cloudflare OAuth client must register.
const Callback = "http://localhost:8976/oauth/callback"

const (
	loginTimeout = 10 * time.Minute
	askTimeout   = 30 * time.Second
)

var (
	// ErrNoClient means this build has no OAuth client for the service and none was chosen.
	ErrNoClient = errors.New("no OAuth client")
	// ErrExpired means the service no longer takes the saved login: it refused to renew it, or refused its token.
	ErrExpired       = errors.New("login expired")
	errTokenRefused  = errors.New("refuses the token")
	errUnknownClient = errors.New("unknown OAuth client")
	errState         = errors.New("the login came back for another request: try again")
	errDenied        = errors.New("the login was refused")
	errPortBusy      = errors.New("the port the login comes back to is busy: close whatever uses it " +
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

func (s Service) unknownClient(clientID string) error {
	return fmt.Errorf("%w %s: copy the Client ID from your client's page on %s and run `fusen connect %s --client-id <id>`",
		errUnknownClient, clientID, s.Label, s.Name)
}

// expired is the saved login the service no longer takes.
func (s Service) expired() error {
	return fmt.Errorf("%s %w; run `fusen connect %s` to log in again", s.Label, ErrExpired, s.Name)
}

// notRenewed explains a refresh that failed. An OAuth error answer from the token endpoint (RFC 6749, 5.2; GitHub
// sends it with status 200) means the saved login is no good any more; anything else (no answer, 429, 5xx) may pass.
func (s Service) notRenewed(err error) error {
	var answer *oauth2.RetrieveError
	if errors.As(err, &answer) && answer.ErrorCode != "" {
		return &refusedRenewalError{service: s, answer: answer}
	}
	return fmt.Errorf("renew the %s login: %w", s.Label, err)
}

type refusedRenewalError struct {
	service Service
	answer  *oauth2.RetrieveError
}

func (e *refusedRenewalError) Error() string {
	return fmt.Sprintf("%s %s: it wasn't renewed (%s); run `fusen connect %s` to log in again",
		e.service.Label, ErrExpired, e.answer.ErrorCode, e.service.Name)
}

func (e *refusedRenewalError) Unwrap() []error { return []error{ErrExpired, e.answer} }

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
	var refused *oauth2.RetrieveError
	if errors.As(err, &refused) && refused.Response.StatusCode == http.StatusNotFound {
		return nil, s.unknownClient(clientID)
	}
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
		s.showResult(w, answer.err)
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
	err = s.askFirst(ctx, address, clientID)
	if err != nil {
		return nil, err
	}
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

// showResult sends the browser its page whole before it returns: the login, and the server with it, may end as soon as
// it has the answer.
func (s Service) showResult(w http.ResponseWriter, result error) {
	page := s.callbackPage(result)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Content-Length", strconv.Itoa(len(page)))
	if result != nil {
		w.WriteHeader(http.StatusBadRequest)
	}
	_, _ = w.Write(page)
	_ = http.NewResponseController(w).Flush() // Fails only when the browser is gone, and then nobody waits for the page.
}

// callbackPage is what the browser shows once the service sends it back. It words each outcome itself: the text the
// request carried never reaches the page.
func (s Service) callbackPage(err error) []byte {
	again := " To try again, run fusen connect " + s.Name + " in your terminal."
	switch {
	case err == nil:
		return web.Notice("", "Logged in to "+s.Label, "You can close this tab. fusen finishes the setup in your terminal.")
	case errors.Is(err, errDenied):
		return web.Notice("", "Couldn't log in to "+s.Label, s.Label+" didn't give fusen access."+again)
	default:
		return web.Notice("", "Couldn't log in to "+s.Label, "This link belongs to an earlier login."+again)
	}
}

// askFirst asks the consent address what a browser would get, without following the answer or logging in. A request
// the service won't take (a client it doesn't know, a callback or scope the client doesn't allow) is refused at once
// with an OAuth error, which a browser would show on the service's own page and never bring back (RFC 6749, 4.1.2.1).
func (s Service) askFirst(ctx context.Context, address, clientID string) error {
	ctx, cancel := context.WithTimeout(ctx, askTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, http.NoBody)
	if err != nil {
		return fmt.Errorf("ask %s: %w", s.Label, err)
	}
	stay := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	resp, err := stay.Do(req)
	if err != nil {
		return fmt.Errorf("reach %s: %w", s.Label, err)
	}
	err = resp.Body.Close()
	if err != nil {
		return fmt.Errorf("read %s's answer: %w", s.Label, err)
	}
	next, err := resp.Location()
	if errors.Is(err, http.ErrNoLocation) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("read %s's answer: %w", s.Label, err)
	}
	query := next.Query()
	refused := query.Get("error")
	switch refused {
	case "":
		return nil
	case "invalid_client":
		return s.unknownClient(clientID)
	default:
		return fmt.Errorf("%w: %s %s", errDenied, refused, query.Get("error_description"))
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
