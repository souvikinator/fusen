package cli

import (
	"bytes"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const oldClaudeSettings = `{"hooks": {"Stop": [{"hooks": [{"type": "command", "command": "%s hook listen --agent claude"}]}]}}`

type refreshCase struct {
	home, binary, settings string
	log                    bytes.Buffer
}

func newRefreshCase(t *testing.T) *refreshCase {
	t.Helper()
	c := &refreshCase{home: t.TempDir(), binary: filepath.Join(t.TempDir(), "fusen")}
	c.settings = filepath.Join(c.home, ".claude", "settings.json")
	for _, dir := range []string{filepath.Dir(c.settings), filepath.Join(c.home, ".codex")} {
		err := os.MkdirAll(dir, 0o755)
		if err != nil {
			t.Fatal(err)
		}
	}
	err := os.WriteFile(c.binary, []byte("#!/bin/sh\n"), 0o755)
	if err != nil {
		t.Fatal(err)
	}
	err = os.WriteFile(c.settings, fmt.Appendf(nil, oldClaudeSettings, c.binary), 0o644)
	if err != nil {
		t.Fatal(err)
	}
	return c
}

func (c *refreshCase) refresh(path string) {
	a := &app{env: Env{
		Getenv:     func(key string) string { return map[string]string{"PATH": path}[key] },
		Home:       c.home,
		Executable: c.binary,
		Version:    "new",
	}}
	refreshAgents(a, slog.New(slog.NewTextHandler(&c.log, nil)))
}

func (c *refreshCase) read(t *testing.T) string {
	t.Helper()
	data, err := os.ReadFile(c.settings)
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func TestServeUpdatesTheAgentsFusenIsIn(t *testing.T) {
	t.Parallel()
	c := newRefreshCase(t)
	c.refresh("/nowhere" + string(filepath.ListSeparator) + filepath.Dir(c.binary))
	settings := c.read(t)
	if !strings.Contains(settings, `"asyncRewake": true`) || !strings.Contains(settings, c.binary+" hook pending-comments") {
		t.Errorf("the old hooks were not brought up to date:\n%s", settings)
	}
	if strings.Count(settings, "hook listen --agent claude") != 1 || strings.Count(settings, "hook turn-ended --agent claude") != 3 {
		t.Errorf("the old listen hook is still on Stop, or Stop, StopFailure and Interrupt aren't one hook each, or the prompt has no listener:\n%s", settings)
	}
	_, err := os.Stat(filepath.Join(c.home, ".claude", "skills", "fusen", "SKILL.md"))
	if err != nil {
		t.Errorf("the skill was not written: %v", err)
	}
	_, err = os.Stat(filepath.Join(c.home, ".codex", "hooks.json"))
	if !os.IsNotExist(err) {
		t.Errorf("fusen was wired into Codex, which it was never installed into: %v", err)
	}
	if !strings.Contains(c.log.String(), "updated agent") || strings.Contains(c.log.String(), "Codex") {
		t.Errorf("log: %s", c.log.String())
	}
}

func TestServeLeavesAgentsAloneWhenNotTheFusenOnPath(t *testing.T) {
	t.Parallel()
	c := newRefreshCase(t)
	before := c.read(t)
	c.refresh(t.TempDir())
	after := c.read(t)
	if after != before {
		t.Errorf("a fusen that is not on PATH changed the settings:\n%s", after)
	}
}

// skills.sh and Claude's and Codex's plugins bring fusen's skill without its hooks. Only `fusen install` may add those.
func TestServeLeavesAnAgentAloneThatOnlyHasTheSkill(t *testing.T) {
	t.Parallel()
	c := newRefreshCase(t)
	for _, folder := range []string{".claude", ".hermes"} {
		err := os.RemoveAll(filepath.Join(c.home, folder))
		if err != nil {
			t.Fatal(err)
		}
		skill := filepath.Join(c.home, folder, "skills", "fusen", "SKILL.md")
		err = os.MkdirAll(filepath.Dir(skill), 0o750)
		if err != nil {
			t.Fatal(err)
		}
		err = os.WriteFile(skill, []byte("an older skill"), 0o600)
		if err != nil {
			t.Fatal(err)
		}
	}
	c.refresh(filepath.Dir(c.binary))
	for _, file := range []string{c.settings, filepath.Join(c.home, ".hermes", "plugins", "fusen-bridge", "__init__.py")} {
		_, err := os.Stat(file)
		if !os.IsNotExist(err) {
			t.Errorf("fusen was wired into an agent that only had its skill: %s (%v)", file, err)
		}
	}
	if strings.Contains(c.log.String(), "updated agent") {
		t.Errorf("log: %s", c.log.String())
	}
}

func TestServeLeavesAnotherHermesPluginCalledFusenAlone(t *testing.T) {
	t.Parallel()
	c := newRefreshCase(t)
	hermes := filepath.Join(c.home, ".hermes")
	files := map[string]string{
		filepath.Join(hermes, "plugins", "fusen", "plugin.yaml"): "name: fusen\nversion: '1.1.0'\ndescription: Notes pinned to conversations.\n",
		filepath.Join(hermes, "plugins", "fusen", "__init__.py"): "NOTES = True\n",
		filepath.Join(hermes, "config.yaml"):                     "plugins:\n  enabled:\n    - fusen\n",
	}
	for file, content := range files {
		err := os.MkdirAll(filepath.Dir(file), 0o750)
		if err != nil {
			t.Fatal(err)
		}
		err = os.WriteFile(file, []byte(content), 0o600)
		if err != nil {
			t.Fatal(err)
		}
	}

	c.refresh(filepath.Dir(c.binary))

	for file, want := range files {
		got, err := os.ReadFile(file)
		if err != nil || string(got) != want {
			t.Errorf("%s holds %q (%v), want %q", file, got, err, want)
		}
	}
	if strings.Contains(c.log.String(), "Hermes") {
		t.Errorf("log: %s", c.log.String())
	}
}
