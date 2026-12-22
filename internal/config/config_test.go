package config

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestPageLimits(t *testing.T) {
	t.Parallel()
	cfg := Config{Home: t.TempDir()}
	settings, err := cfg.LoadSettings()
	if err != nil || settings.PageLimits() != defaultLimits {
		t.Fatalf("no settings: %+v %v", settings.PageLimits(), err)
	}
	err = cfg.SaveSettings(Settings{Limits: Limits{TabsPerPage: 5_000}})
	if err != nil {
		t.Fatal(err)
	}
	settings, err = cfg.LoadSettings()
	want := defaultLimits
	want.TabsPerPage = 5_000
	if want.CommentsPerGuestPerMinute != 20 || want.CommentsPerGuest != 200 || want.TabsPerGuest != 10 {
		t.Errorf("each guest's default limits: %+v", want)
	}
	if err != nil || settings.PageLimits() != want {
		t.Errorf("one limit raised: %+v %v", settings.PageLimits(), err)
	}
	for _, negative := range []Limits{{CommentsPerMinute: -1}, {CommentsPerGuestPerMinute: -1}, {CommentsPerGuest: -1}, {TabsPerGuest: -1}} {
		err = cfg.SaveSettings(Settings{Limits: negative})
		if err != nil {
			t.Fatal(err)
		}
		_, err = cfg.LoadSettings()
		if !errors.Is(err, errNegativeLimit) {
			t.Errorf("a negative limit %+v: %v", negative, err)
		}
	}
}

func TestHome(t *testing.T) {
	t.Parallel()
	none := func(string) string { return "" }
	userHome := t.TempDir()
	cfg, err := FromEnv(none, userHome)
	if err != nil || cfg.Home != filepath.Join(userHome, ".fusen") {
		t.Errorf("default home: %+v %v", cfg, err)
	}
	cfg, err = FromEnv(func(name string) string {
		if name == "FUSEN_HOME" {
			return "/data/fusen"
		}
		return ""
	}, "")
	if err != nil || cfg.Home != "/data/fusen" {
		t.Errorf("FUSEN_HOME with no user home: %+v %v", cfg, err)
	}
	_, err = FromEnv(none, "")
	if !errors.Is(err, ErrNoHome) {
		t.Errorf("no home at all: %v", err)
	}
}

func TestSettingsFileWithARetiredKeyStillLoads(t *testing.T) {
	t.Parallel()
	cfg := Config{Home: t.TempDir()}
	err := os.WriteFile(cfg.settingsFile(), []byte(`{"gistViewer": "https://viewer.example/", "hold": ["codex"]}`), 0o600)
	if err != nil {
		t.Fatal(err)
	}
	settings, err := cfg.LoadSettings()
	if err != nil || settings.Viewer() != "https://viewer.example/" {
		t.Errorf("an old settings file: %+v %v", settings, err)
	}
}

func TestWaitSettings(t *testing.T) {
	t.Parallel()
	env := func(vars map[string]string) func(string) string {
		vars["FUSEN_HOME"] = "/data"
		return func(name string) string { return vars[name] }
	}
	cfg, err := FromEnv(env(map[string]string{"FUSEN_LISTEN_WAIT": "90"}), "")
	if err != nil || cfg.ListenWait != 90*time.Second {
		t.Errorf("waits: %+v %v", cfg, err)
	}
	cfg, err = FromEnv(env(map[string]string{}), "")
	if err != nil || cfg.ListenWait != 0 {
		t.Errorf("an unset wait is zero, for the hook's default: %+v %v", cfg, err)
	}
	for _, bad := range []string{"soon", "0", "-5"} {
		_, err := FromEnv(env(map[string]string{"FUSEN_LISTEN_WAIT": bad}), "")
		if !errors.Is(err, errBadWait) {
			t.Errorf("FUSEN_LISTEN_WAIT=%q: %v", bad, err)
		}
	}
}
