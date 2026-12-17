// Package config reads fusen's settings from the environment.
package config

import (
	"errors"
	"fmt"
	"path/filepath"
	"strconv"
	"time"
)

const (
	defaultPort        = 4747
	defaultGuestPort   = 4748
	defaultContentPort = 4749
)

var errBadPort = errors.New("not a port number")

var errBadWait = errors.New("not a number of seconds above zero")

// ErrNoHome means fusen needs the user's home directory and it isn't known.
var ErrNoHome = errors.New("can't find your home directory: is HOME set?")

// Config is where fusen listens and keeps its data.
type Config struct {
	Port                 int
	GuestPort            int
	ContentPort          int
	Home                 string
	ListenWait, HookWait time.Duration
	UpdateURL            string
	CheckUpdates         bool
}

// FromEnv reads the FUSEN_* variables, falling back to the defaults.
func FromEnv(getenv func(string) string, userHome string) (Config, error) {
	cfg := Config{
		Home:         getenv("FUSEN_HOME"),
		UpdateURL:    getenv("FUSEN_UPDATE_URL"),
		CheckUpdates: getenv("FUSEN_NO_UPDATE_CHECK") != "1",
	}
	if cfg.Home == "" {
		if userHome == "" {
			return Config{}, ErrNoHome
		}
		cfg.Home = filepath.Join(userHome, ".fusen")
	}
	var err error
	cfg.Port, err = port(getenv, "FUSEN_PORT", defaultPort)
	if err != nil {
		return Config{}, err
	}
	cfg.GuestPort, err = port(getenv, "FUSEN_GUEST_PORT", defaultGuestPort)
	if err != nil {
		return Config{}, err
	}
	cfg.ContentPort, err = port(getenv, "FUSEN_CONTENT_PORT", defaultContentPort)
	if err != nil {
		return Config{}, err
	}
	cfg.ListenWait, err = wait(getenv, "FUSEN_LISTEN_WAIT")
	if err != nil {
		return Config{}, err
	}
	cfg.HookWait, err = wait(getenv, "FUSEN_HOOK_WAIT")
	if err != nil {
		return Config{}, err
	}
	return cfg, nil
}

func wait(getenv func(string) string, name string) (time.Duration, error) {
	text := getenv(name)
	if text == "" {
		return 0, nil
	}
	seconds, err := strconv.ParseFloat(text, 64)
	if err != nil || seconds <= 0 {
		return 0, fmt.Errorf("%s=%q: %w", name, text, errBadWait)
	}
	return time.Duration(seconds * float64(time.Second)), nil
}

func port(getenv func(string) string, name string, fallback int) (int, error) {
	text := getenv(name)
	if text == "" {
		return fallback, nil
	}
	value, err := strconv.Atoi(text)
	if err != nil || value <= 0 || value > 65535 {
		return 0, fmt.Errorf("%s=%q: %w", name, text, errBadPort)
	}
	return value, nil
}

// StateFile is where pages and comments are kept.
func (c Config) StateFile() string { return filepath.Join(c.Home, "state.json") }

// LogFile is where the background process writes its log.
func (c Config) LogFile() string { return filepath.Join(c.Home, "server.log") }

// KeyFile holds the owner key that the CLI and agents send; browsers never see it.
func (c Config) KeyFile() string { return filepath.Join(c.Home, "key") }

// CloudflareFile holds the connection to the owner's Cloudflare Worker.
func (c Config) CloudflareFile() string { return filepath.Join(c.Home, "cloudflare.json") }

// LoginsFile holds the tokens fusen logged in to Cloudflare and GitHub with.
func (c Config) LoginsFile() string { return filepath.Join(c.Home, "credentials.json") }

// UpdateFile remembers the latest release fusen found, and when it looked.
func (c Config) UpdateFile() string { return filepath.Join(c.Home, "update.json") }

// UpdateStatusFile says how the last `fusen update` went, for the owner's page.
func (c Config) UpdateStatusFile() string { return filepath.Join(c.Home, "update-status.json") }

// UpdateLogFile is where an update started from the page writes what it does.
func (c Config) UpdateLogFile() string { return filepath.Join(c.Home, "update.log") }

// VersionsDir holds every published version of every page.
func (c Config) VersionsDir() string { return filepath.Join(c.Home, "versions") }

// OwnerBase is the owner's address, as the CLI and agents reach it.
func (c Config) OwnerBase() string { return fmt.Sprintf("http://127.0.0.1:%d", c.Port) }

// ContentBase is where pages under review are served from, inside the owner's view.
func (c Config) ContentBase() string { return fmt.Sprintf("http://127.0.0.1:%d", c.ContentPort) }
