package config

import (
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"slices"

	"github.com/souvikinator/fusen/internal/safefile"
	"github.com/souvikinator/fusen/web"
)

// DefaultGistViewer shows a gist's HTML file as a page.
const DefaultGistViewer = "https://gistpreview.github.io/"

// Settings are the owner's choices that outlive a process.
type Settings struct {
	GistViewer string            `json:"gistViewer,omitempty"`
	Limits     Limits            `json:"limits,omitzero"`
	Hold       []string          `json:"hold,omitempty"`
	Clients    map[string]string `json:"clients,omitempty"`
}

// WithClient returns the settings with the service using clientID, or the built-in client if empty.
func (s Settings) WithClient(service, clientID string) Settings {
	s.Clients = maps.Clone(s.Clients)
	if clientID == "" {
		delete(s.Clients, service)
		return s
	}
	if s.Clients == nil {
		s.Clients = map[string]string{}
	}
	s.Clients[service] = clientID
	return s
}

// Limits cap one shared page and each guest on it; the defaults suit Cloudflare's free plan.
type Limits struct {
	CommentsPerMinute int `json:"commentsPerMinute,omitempty"`
	CommentsPerPage   int `json:"commentsPerPage,omitempty"`
	TabsPerPage       int `json:"tabsPerPage,omitempty"`

	CommentsPerGuestPerMinute int `json:"commentsPerGuestPerMinute,omitempty"`
	CommentsPerGuest          int `json:"commentsPerGuest,omitempty"`
	TabsPerGuest              int `json:"tabsPerGuest,omitempty"`
}

var errNegativeLimit = errors.New("limits can't be negative")

var defaultLimits = Limits(web.Limits().Page)

// PageLimits are the settings' limits, with defaults filled in.
func (s Settings) PageLimits() Limits {
	return Limits{
		CommentsPerMinute: cmp.Or(s.Limits.CommentsPerMinute, defaultLimits.CommentsPerMinute),
		CommentsPerPage:   cmp.Or(s.Limits.CommentsPerPage, defaultLimits.CommentsPerPage),
		TabsPerPage:       cmp.Or(s.Limits.TabsPerPage, defaultLimits.TabsPerPage),

		CommentsPerGuestPerMinute: cmp.Or(s.Limits.CommentsPerGuestPerMinute, defaultLimits.CommentsPerGuestPerMinute),
		CommentsPerGuest:          cmp.Or(s.Limits.CommentsPerGuest, defaultLimits.CommentsPerGuest),
		TabsPerGuest:              cmp.Or(s.Limits.TabsPerGuest, defaultLimits.TabsPerGuest),
	}
}

// Holds reports whether the agent's turns should hold for comments rather than be woken.
func (s Settings) Holds(agent string) bool { return slices.Contains(s.Hold, agent) }

// WithHold returns the settings with the agent's turns holding for comments, or not.
func (s Settings) WithHold(agent string, hold bool) Settings {
	s.Hold = slices.DeleteFunc(slices.Clone(s.Hold), func(name string) bool { return name == agent })
	if hold {
		s.Hold = append(s.Hold, agent)
	}
	return s
}

// Viewer is the gist viewer to link to.
func (s Settings) Viewer() string {
	if s.GistViewer == "" {
		return DefaultGistViewer
	}
	return s.GistViewer
}

func (c Config) settingsFile() string { return filepath.Join(c.Home, "settings.json") }

// LoadSettings reads the settings; a missing file means the defaults.
func (c Config) LoadSettings() (Settings, error) {
	data, err := os.ReadFile(c.settingsFile())
	if errors.Is(err, fs.ErrNotExist) {
		return Settings{}, nil
	}
	if err != nil {
		return Settings{}, fmt.Errorf("read settings: %w", err)
	}
	var settings Settings
	err = json.Unmarshal(data, &settings)
	if err != nil {
		return Settings{}, fmt.Errorf("read %s: %w", c.settingsFile(), err)
	}
	limits := settings.Limits
	lowest := min(
		limits.CommentsPerMinute, limits.CommentsPerPage, limits.TabsPerPage,
		limits.CommentsPerGuestPerMinute, limits.CommentsPerGuest, limits.TabsPerGuest,
	)
	if lowest < 0 {
		return Settings{}, fmt.Errorf("read %s: %w", c.settingsFile(), errNegativeLimit)
	}
	return settings, nil
}

// SaveSettings writes the settings to a private file.
func (c Config) SaveSettings(settings Settings) error {
	data, err := json.MarshalIndent(settings, "", "  ")
	if err != nil {
		return fmt.Errorf("write settings: %w", err)
	}
	err = os.MkdirAll(c.Home, safefile.PrivateDir)
	if err != nil {
		return fmt.Errorf("write settings: %w", err)
	}
	return safefile.Write(c.settingsFile(), append(data, '\n'), safefile.PrivateFile)
}
