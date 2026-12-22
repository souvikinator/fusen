package login

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sync"

	"golang.org/x/oauth2"

	"github.com/souvikinator/fusen/internal/config"
	"github.com/souvikinator/fusen/internal/safefile"
)

// ErrNotConnected means fusen has no token from the current client for the service.
var ErrNotConnected = errors.New("not connected")

type saved struct {
	ClientID string        `json:"clientId"`
	Token    *oauth2.Token `json:"token"`
}

// Store keeps the tokens in one private file.
type Store struct {
	file string
	mu   sync.Mutex
}

// NewStore keeps tokens in file.
func NewStore(file string) *Store { return &Store{file: file} }

func (s *Store) load() (map[string]saved, error) {
	data, exists, err := safefile.Read(s.file)
	if err != nil {
		return nil, fmt.Errorf("read logins: %w", err)
	}
	all := map[string]saved{}
	if !exists {
		return all, nil
	}
	err = json.Unmarshal(data, &all)
	if err != nil {
		return nil, fmt.Errorf("read %s: %w", s.file, err)
	}
	return all, nil
}

func (s *Store) write(all map[string]saved) error {
	data, err := json.MarshalIndent(all, "", "  ")
	if err != nil {
		return fmt.Errorf("save logins: %w", err)
	}
	return safefile.WritePrivate(s.file, append(data, '\n'))
}

// Save keeps the service's token and the client it came from.
func (s *Store) Save(service Service, clientID string, tok *oauth2.Token) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	all, err := s.load()
	if err != nil {
		return err
	}
	all[service.Name] = saved{ClientID: clientID, Token: tok}
	return s.write(all)
}

// Forget drops the service's token.
func (s *Store) Forget(service Service) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	all, err := s.load()
	if err != nil {
		return err
	}
	_, ok := all[service.Name]
	if !ok {
		return nil
	}
	delete(all, service.Name)
	return s.write(all)
}

// Has reports whether the store keeps a token for the service from clientID.
func (s *Store) Has(service Service, clientID string) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	all, err := s.load()
	if err != nil {
		return false, err
	}
	_, ok := keptToken(all, service, clientID)
	return ok, nil
}

func keptToken(all map[string]saved, service Service, clientID string) (saved, bool) {
	kept, ok := all[service.Name]
	return kept, ok && kept.ClientID == clientID && kept.Token != nil
}

// Renew passes renew the service's token for clientID, under the store's lock, and saves what
// it returns if the access token changed. It reports false when there is no such token.
func (s *Store) Renew(service Service, clientID string, renew func(*oauth2.Token) (*oauth2.Token, error)) (*oauth2.Token, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	all, err := s.load()
	if err != nil {
		return nil, false, err
	}
	kept, ok := keptToken(all, service, clientID)
	if !ok {
		return nil, false, nil
	}
	fresh, err := renew(kept.Token)
	if err != nil {
		return nil, true, err
	}
	if fresh.AccessToken != kept.Token.AccessToken {
		all[service.Name] = saved{ClientID: clientID, Token: fresh}
		err = s.write(all)
		if err != nil {
			return nil, true, err
		}
	}
	return fresh, true, nil
}

// Tokens gives a service's access token whenever a call needs one.
type Tokens interface {
	Token(ctx context.Context) (string, error)
	// Refused is what to tell the owner when the service refuses the token: log in again, or, for a token from the
	// environment, which no login replaces, change the variable.
	Refused() error
}

// Logins picks each service's token: from the environment, else from the store.
type Logins struct {
	Store   *Store
	builtin map[string]string
	cfg     config.Config
	getenv  func(string) string
}

// New returns the owner's logins, with the built-in clients by service name.
func New(cfg config.Config, builtin map[string]string, getenv func(string) string) *Logins {
	return &Logins{Store: NewStore(cfg.LoginsFile()), builtin: builtin, cfg: cfg, getenv: getenv}
}

// ClientID is the client the service logs in with now.
func (l *Logins) ClientID(service Service) (string, error) {
	settings, err := l.cfg.LoadSettings()
	if err != nil {
		return "", err
	}
	return service.ClientID(settings.Clients[service.Name], l.builtin[service.Name])
}

// BuiltinClientID is the client this build comes with for the service.
func (l *Logins) BuiltinClientID(service Service) (string, error) {
	return service.ClientID("", l.builtin[service.Name])
}

// TokenVariable is the environment variable the service's token comes from, which no login replaces, or "".
func (l *Logins) TokenVariable(service Service) string {
	for _, name := range service.TokenEnv {
		if l.getenv(name) != "" {
			return name
		}
	}
	return ""
}

func (l *Logins) fromEnv(service Service) string {
	name := l.TokenVariable(service)
	if name == "" {
		return ""
	}
	return l.getenv(name)
}

// Connected reports whether the service has a token to use, without refreshing it.
func (l *Logins) Connected(service Service) (bool, error) {
	if l.TokenVariable(service) != "" {
		return true, nil
	}
	clientID, err := l.ClientID(service)
	if errors.Is(err, ErrNoClient) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return l.Store.Has(service, clientID)
}

// Tokens gives the service's token, refreshing and saving it once it expires.
func (l *Logins) Tokens(service Service) Tokens { return &source{logins: l, service: service} }

type source struct {
	logins  *Logins
	service Service
}

func (t *source) Token(ctx context.Context) (string, error) {
	fromEnv := t.logins.fromEnv(t.service)
	if fromEnv != "" {
		return fromEnv, nil
	}
	clientID, err := t.logins.ClientID(t.service)
	if err != nil {
		return "", err
	}
	fresh, ok, err := t.logins.Store.Renew(t.service, clientID, func(tok *oauth2.Token) (*oauth2.Token, error) {
		if !tok.Valid() && tok.RefreshToken == "" {
			return nil, t.service.expired()
		}
		fresh, refreshErr := t.service.config(clientID).TokenSource(ctx, tok).Token()
		if refreshErr != nil {
			return nil, t.service.notRenewed(refreshErr)
		}
		return fresh, nil
	})
	if err != nil {
		return "", err
	}
	if !ok {
		return "", fmt.Errorf("%w to %s: run `fusen connect %s`", ErrNotConnected, t.service.Label, t.service.Name)
	}
	return fresh.AccessToken, nil
}

func (t *source) Refused() error {
	name := t.logins.TokenVariable(t.service)
	if name != "" {
		return fmt.Errorf("%s %w in %s: replace it, or unset it and run `fusen connect %s`", t.service.Label, errTokenRefused, name, t.service.Name)
	}
	return t.service.expired()
}
