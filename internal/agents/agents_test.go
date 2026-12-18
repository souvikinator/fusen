package agents

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func installAll(t *testing.T, home string) []string {
	t.Helper()
	var log []string
	for _, driver := range Drivers {
		changes, _ := install(t, driver, home, "/opt/fusen bin/fusen", false)
		log = append(log, changes.Log...)
	}
	return log
}

func install(t *testing.T, driver Driver, home, executable string, dryRun bool) (changes *ChangeSet, note string) {
	t.Helper()
	ctx := &InstallContext{
		Home:       home,
		Getenv:     func(string) string { return "" },
		Executable: executable,
		Changes:    &ChangeSet{DryRun: dryRun},
	}
	note, err := driver.Install(ctx)
	if err != nil {
		t.Fatalf("%s: %v", driver.Name, err)
	}
	return ctx.Changes, note
}

func writeFile(t *testing.T, file, content string) {
	t.Helper()
	err := os.MkdirAll(filepath.Dir(file), 0o755)
	if err != nil {
		t.Fatal(err)
	}
	err = os.WriteFile(file, []byte(content), 0o644)
	if err != nil {
		t.Fatal(err)
	}
}

func readJSON(t *testing.T, file string, into any) {
	t.Helper()
	data, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	err = json.Unmarshal(data, into)
	if err != nil {
		t.Fatal(err)
	}
}

type hookFile struct {
	Hooks map[string][]struct {
		Hooks []commandHook `json:"hooks"`
	} `json:"hooks"`
}

func TestInstallKeepsUserConfigAndIsIdempotent(t *testing.T) {
	t.Parallel()
	home := t.TempDir()
	settings := filepath.Join(home, ".claude", "settings.json")
	err := os.MkdirAll(filepath.Dir(settings), 0o755)
	if err != nil {
		t.Fatal(err)
	}
	existing := `{"model": "opus", "hooks": {"Stop": [
	  {"hooks": [{"type": "command", "command": "say done"}]},
	  {"hooks": [{"type": "command", "command": "node \"/old/margin/bin/fusen.js\" hook listen --agent claude"}]}
	]}, "zebra": 1}`
	err = os.WriteFile(settings, []byte(existing), 0o644)
	if err != nil {
		t.Fatal(err)
	}

	installAll(t, home)
	for _, line := range installAll(t, home) {
		if !strings.HasPrefix(line, "unchanged") {
			t.Errorf("second install changed something: %s", line)
		}
	}

	raw, err := os.ReadFile(settings)
	if err != nil {
		t.Fatal(err)
	}
	text := string(raw)
	model, hooks, zebra := strings.Index(text, `"model"`), strings.Index(text, `"hooks"`), strings.Index(text, `"zebra"`)
	if model > hooks || hooks > zebra {
		t.Errorf("key order changed:\n%s", text)
	}
	var claude hookFile
	readJSON(t, settings, &claude)
	stop := claude.Hooks["Stop"]
	if len(stop) != 2 || stop[0].Hooks[0].Command != "say done" {
		t.Fatalf("Stop groups = %+v", stop)
	}
	wake := stop[1].Hooks[0]
	if wake.Command != `'/opt/fusen bin/fusen' hook stop --agent claude` || !wake.AsyncRewake || wake.StatusMessage != "" {
		t.Errorf("claude stop hook = %+v", wake)
	}
	_, statErr := os.Stat(settings + ".bak")
	if statErr != nil {
		t.Error("no backup of the settings fusen changed")
	}

	var codex hookFile
	readJSON(t, filepath.Join(home, ".codex", "hooks.json"), &codex)
	hold := codex.Hooks["Stop"][len(codex.Hooks["Stop"])-1].Hooks[0]
	if !strings.HasSuffix(hold.Command, "hook stop --agent codex") || hold.AsyncRewake || !strings.Contains(hold.StatusMessage, "no tokens used") {
		t.Errorf("codex stop hook = %+v", hold)
	}
	if len(codex.Hooks["UserPromptSubmit"]) != 1 {
		t.Error("codex has no prompt hook")
	}

	for _, file := range []string{
		".claude/skills/fusen/SKILL.md",
		".config/opencode/plugins/fusen.js",
		".pi/agent/extensions/fusen.ts",
		".omp/agent/extensions/fusen.ts",
	} {
		_, statErr := os.Stat(filepath.Join(home, file))
		if statErr != nil {
			t.Errorf("missing %s", file)
		}
	}
	agentsMD, err := os.ReadFile(filepath.Join(home, ".codex", "AGENTS.md"))
	if err != nil || !strings.Contains(string(agentsMD), "<!-- fusen:begin -->") || strings.HasPrefix(string(agentsMD), "---") {
		t.Errorf("AGENTS.md = %q", agentsMD)
	}
}

func TestInstallKeepsPermissionsAndSymlinks(t *testing.T) {
	t.Parallel()
	home := t.TempDir()
	dotfiles := filepath.Join(t.TempDir(), "settings.json")
	err := os.WriteFile(dotfiles, []byte(`{"env": {"TOKEN": "x"}}`), 0o600)
	if err != nil {
		t.Fatal(err)
	}
	settings := filepath.Join(home, ".claude", "settings.json")
	err = os.MkdirAll(filepath.Dir(settings), 0o755)
	if err != nil {
		t.Fatal(err)
	}
	err = os.Symlink(dotfiles, settings)
	if err != nil {
		t.Fatal(err)
	}
	installAll(t, home)
	info, err := os.Lstat(settings)
	if err != nil || info.Mode()&os.ModeSymlink == 0 {
		t.Fatalf("the settings symlink was replaced: %v", err)
	}
	for _, file := range []string{dotfiles, dotfiles + ".bak"} {
		info, err := os.Stat(file)
		if err != nil || info.Mode().Perm() != 0o600 {
			t.Errorf("%s: %v %v", file, info, err)
		}
	}
	var updated hookFile
	readJSON(t, dotfiles, &updated)
	if len(updated.Hooks["Stop"]) != 1 {
		t.Errorf("hooks not written through the link: %+v", updated)
	}
}

func TestInstructionsReplaceTheirOwnBlockOnly(t *testing.T) {
	t.Parallel()
	file := filepath.Join(t.TempDir(), "AGENTS.md")
	err := os.WriteFile(file, []byte("# Mine\n\n<!-- fusen:begin -->\nold\n<!-- fusen:end -->\n\n## After\n"), 0o644)
	if err != nil {
		t.Fatal(err)
	}
	changes := &ChangeSet{}
	err = changes.Instructions(file, []byte("---\nname: x\n---\nnew text\n"))
	if err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	want := "# Mine\n\n<!-- fusen:begin -->\nnew text\n<!-- fusen:end -->\n\n## After\n"
	if string(got) != want {
		t.Errorf("got %q, want %q", got, want)
	}
}

func TestDryRunWritesNothing(t *testing.T) {
	t.Parallel()
	file := filepath.Join(t.TempDir(), "x", "settings.json")
	changes := &ChangeSet{DryRun: true}
	err := changes.Write(file, []byte("{}"))
	if err != nil {
		t.Fatal(err)
	}
	_, err = os.Stat(file)
	if !os.IsNotExist(err) {
		t.Fatal("dry run wrote the file")
	}
	if len(changes.Log) != 1 || !strings.HasPrefix(changes.Log[0], "created") {
		t.Fatalf("log = %v", changes.Log)
	}
}

func TestSessionFromEnvironment(t *testing.T) {
	t.Parallel()
	env := map[string]string{"CLAUDE_CODE_SESSION_ID": "abc"}
	session, agent := FromEnvironment(func(name string) string { return env[name] })
	if session != "abc" || agent != "claude" {
		t.Fatalf("got %q %q", session, agent)
	}
	env["FUSEN_SESSION"] = "manual"
	session, _ = FromEnvironment(func(name string) string { return env[name] })
	if session != "manual" {
		t.Fatalf("FUSEN_SESSION should win, got %q", session)
	}
	codex := map[string]string{"CODEX_SESSION_ID": "019a", "CODEX_THREAD_ID": "sub"}
	session, agent = FromEnvironment(func(name string) string { return codex[name] })
	if session != "019a" || agent != "codex" {
		t.Fatalf("codex: got %q %q", session, agent)
	}
}

func TestADryRunTellsNotInstalledFromOutOfDate(t *testing.T) {
	t.Parallel()
	home := t.TempDir()
	writeFile(t, filepath.Join(home, ".claude", "settings.json"), `{"hooks": {"Stop": [{"hooks": [{"type": "command", "command": "say done"}]}]}}`)
	writeFile(t, filepath.Join(home, ".codex", "AGENTS.md"), "# Mine\n")
	for _, driver := range Drivers {
		changes, _ := install(t, driver, home, "/usr/local/bin/fusen", true)
		if changes.Found || changes.Changed == 0 {
			t.Errorf("%s before any install: found %v, %d to change; want nothing found, something to change", driver.Name, changes.Found, changes.Changed)
		}
	}
	for _, driver := range Drivers {
		install(t, driver, home, "/usr/local/bin/fusen", false)
		changes, _ := install(t, driver, home, "/usr/local/bin/fusen", true)
		if !changes.Found || changes.Changed != 0 {
			t.Errorf("%s once installed: found %v, %d to change; want found, nothing to change", driver.Name, changes.Found, changes.Changed)
		}
	}
	for _, driver := range Drivers {
		changes, _ := install(t, driver, home, "/somewhere/else/fusen", true)
		if !changes.Found || changes.Changed == 0 {
			t.Errorf("%s installed by another fusen: found %v, %d to change; want found, something to change", driver.Name, changes.Found, changes.Changed)
		}
	}
}

func TestPluginsKnowTheBinaryAndTheAgentTheyWereInstalledFor(t *testing.T) {
	t.Parallel()
	home := t.TempDir()
	installAll(t, home)
	for file, agent := range map[string]string{
		".config/opencode/plugins/fusen.js": "opencode",
		".pi/agent/extensions/fusen.ts":     "pi",
		".omp/agent/extensions/fusen.ts":    "omp",
	} {
		plugin, err := os.ReadFile(filepath.Join(home, file))
		if err != nil {
			t.Fatal(err)
		}
		text := string(plugin)
		if !strings.Contains(text, `const FUSEN = "/opt/fusen bin/fusen";`) || !strings.Contains(text, `const AGENT = "`+agent+`";`) || strings.Contains(text, "__FUSEN") {
			t.Errorf("%s doesn't name its binary and agent:\n%s", file, text[:min(len(text), 600)])
		}
	}
}

func TestInstallingTwiceUnderAnyNameAddsOneHook(t *testing.T) {
	t.Parallel()
	home := t.TempDir()
	install(t, claude, home, "/opt/bin/tg", false)
	changes, _ := install(t, claude, home, "/opt/bin/tg", false)
	if changes.Changed != 0 {
		t.Errorf("the second install changed something: %v", changes.Log)
	}
	var settings hookFile
	readJSON(t, filepath.Join(home, ".claude", "settings.json"), &settings)
	stop := settings.Hooks["Stop"]
	if len(stop) != 1 || stop[0].Hooks[0].Command != "/opt/bin/tg hook stop --agent claude" {
		t.Errorf("Stop hooks = %+v", stop)
	}
}

func TestInstallLeavesCodexConfigAlone(t *testing.T) {
	t.Parallel()
	home := t.TempDir()
	config := "[features]\ncodex_hooks = false\n\n[mcp_servers.x]\nhooks = false\n"
	file := filepath.Join(home, ".codex", "config.toml")
	writeFile(t, file, config)
	_, note := install(t, codex, home, "/usr/local/bin/fusen", false)
	got, err := os.ReadFile(file)
	if err != nil || string(got) != config {
		t.Errorf("config.toml changed: %q (%v)", got, err)
	}
	if !strings.Contains(note, "switched off") {
		t.Errorf("install didn't say hooks are off: %q", note)
	}
}

func claudeHooks(t *testing.T, home string) map[string][]commandHook {
	t.Helper()
	var settings hookFile
	readJSON(t, filepath.Join(home, ".claude", "settings.json"), &settings)
	byEvent := map[string][]commandHook{}
	for event, groups := range settings.Hooks {
		for _, group := range groups {
			byEvent[event] = append(byEvent[event], group.Hooks...)
		}
	}
	return byEvent
}

func TestClaudeGetsHooksForEveryWayATurnEnds(t *testing.T) {
	t.Parallel()
	home := t.TempDir()
	install(t, claude, home, "/opt/bin/fusen", false)
	got := claudeHooks(t, home)
	stop := commandHook{Type: "command", Command: "/opt/bin/fusen hook stop --agent claude", AsyncRewake: true, Timeout: int(ListenTimeout.Seconds())}
	want := map[string]commandHook{
		"Stop":             stop,
		"StopFailure":      stop,
		"UserPromptSubmit": {Type: "command", Command: "/opt/bin/fusen hook prompt"},
		"Interrupt":        {Type: "command", Command: "/opt/bin/fusen hook interrupt", Timeout: int(InterruptTimeout.Seconds())},
	}
	if len(got) != len(want) {
		t.Errorf("events = %v, want %d of them", got, len(want))
	}
	for event, hook := range want {
		if len(got[event]) != 1 || got[event][0] != hook {
			t.Errorf("%s hooks = %+v, want [%+v]", event, got[event], hook)
		}
	}
}

func TestCodexStillGetsOnlyStopAndPrompt(t *testing.T) {
	t.Parallel()
	home := t.TempDir()
	install(t, codex, home, "/opt/bin/fusen", false)
	var settings hookFile
	readJSON(t, filepath.Join(home, ".codex", "hooks.json"), &settings)
	if len(settings.Hooks) != 2 || len(settings.Hooks["Stop"]) != 1 || len(settings.Hooks["UserPromptSubmit"]) != 1 {
		t.Errorf("codex hooks = %+v", settings.Hooks)
	}
}

func TestInstallingOverAnOldClaudeInstallAddsTheNewEventsOnce(t *testing.T) {
	t.Parallel()
	home := t.TempDir()
	writeFile(t, filepath.Join(home, ".claude", "settings.json"), `{"hooks": {
	  "Stop": [
	    {"hooks": [{"type": "command", "command": "say done"}]},
	    {"hooks": [{"type": "command", "command": "/opt/bin/fusen hook stop --agent claude", "asyncRewake": true, "timeout": 86400}]}
	  ],
	  "Interrupt": [{"hooks": [{"type": "command", "command": "say stopped"}]}],
	  "UserPromptSubmit": [{"hooks": [{"type": "command", "command": "/opt/bin/fusen hook prompt"}]}]
	}}`)

	changes, _ := install(t, claude, home, "/opt/bin/fusen", false)
	if !changes.Found || changes.Changed == 0 {
		t.Errorf("upgrade: found %v, %d changed; want found and changed", changes.Found, changes.Changed)
	}
	got := claudeHooks(t, home)
	if len(got["StopFailure"]) != 1 || len(got["Stop"]) != 2 || got["Stop"][0].Command != "say done" {
		t.Errorf("Stop = %+v, StopFailure = %+v", got["Stop"], got["StopFailure"])
	}
	if len(got["Interrupt"]) != 2 || got["Interrupt"][0].Command != "say stopped" || got["Interrupt"][1].Command != "/opt/bin/fusen hook interrupt" {
		t.Errorf("Interrupt = %+v", got["Interrupt"])
	}

	again, _ := install(t, claude, home, "/opt/bin/fusen", false)
	if again.Changed != 0 {
		t.Errorf("the second install changed something: %v", again.Log)
	}
}
