package login

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"

	"golang.org/x/oauth2"

	"github.com/souvikinator/fusen/internal/config"
	"github.com/souvikinator/fusen/internal/safefile"
)

var (
	// ErrNotConnected means fusen has no token from the current client for the service.
	ErrNotConnected = errors.New("not connected")
	errExpired      = errors.New("the login expired")
)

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
	err = os.MkdirAll(filepath.Dir(s.file), safefile.PrivateDir)
	if err != nil {
		return fmt.Errorf("save logins: %w", err)
	}
	return safefile.Write(s.file, append(data, '\n'), safefile.PrivateFile)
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

// Tokens gives a service's access token whenever a call needs one.
type Tokens interface {
	Token(ctx context.Context) (string, error)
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

func (l *Logins) fromEnv(service Service) string {
	for _, name := range service.TokenEnv {
		value := l.getenv(name)
		if value != "" {
			return value
		}
	}
	return ""
}

// Connected reports whether the service has a token to use, without refreshing it.
func (l *Logins) Connected(service Service) (bool, error) {
	if l.fromEnv(service) != "" {
		return true, nil
	}
	clientID, err := l.ClientID(service)
	if errors.Is(err, ErrNoClient) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	l.Store.mu.Lock()
	defer l.Store.mu.Unlock()
	all, err := l.Store.load()
	if err != nil {
		return false, err
	}
	kept, ok := all[service.Name]
	return ok && kept.ClientID == clientID && kept.Token != nil, nil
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
	store := t.logins.Store
	store.mu.Lock()
	defer store.mu.Unlock()
	all, err := store.load()
	if err != nil {
		return "", err
	}
	kept, ok := all[t.service.Name]
	if !ok || kept.ClientID != clientID || kept.Token == nil {
		return "", fmt.Errorf("%w to %s: run `fusen connect %s`", ErrNotConnected, t.service.Label, t.service.Name)
	}
	fresh, err := t.service.config(clientID).TokenSource(ctx, kept.Token).Token()
	if err != nil {
		return "", fmt.Errorf("%w: %w: run `fusen connect %s` to log in again", errExpired, err, t.service.Name)
	}
	if fresh.AccessToken != kept.Token.AccessToken {
		all[t.service.Name] = saved{ClientID: clientID, Token: fresh}
		err = store.write(all)
		if err != nil {
			return "", err
		}
	}
	return fresh.AccessToken, nil
}
