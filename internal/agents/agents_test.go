package agents

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/souvikinator/fusen/plugins"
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
	Hooks map[string][]hookGroup `json:"hooks"`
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
	  {"hooks": [{"type": "command", "command": "/old/bin/fusen hook listen --agent claude"}]}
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
	ended := stop[1].Hooks[0]
	if ended.Command != `exec '/opt/fusen bin/fusen' hook turn-ended --agent claude` || ended.AsyncRewake {
		t.Errorf("claude stop hook = %+v", ended)
	}
	_, statErr := os.Stat(settings + ".bak")
	if statErr != nil {
		t.Error("no backup of the settings fusen changed")
	}

	var codex hookFile
	readJSON(t, filepath.Join(home, ".codex", "hooks.json"), &codex)
	ended = codex.Hooks["Stop"][len(codex.Hooks["Stop"])-1].Hooks[0]
	if !strings.HasSuffix(ended.Command, "hook turn-ended --agent codex") || ended.AsyncRewake {
		t.Errorf("codex stop hook = %+v", ended)
	}
	if len(codex.Hooks["UserPromptSubmit"]) != 1 || len(codex.Hooks["UserPromptSubmit"][0].Hooks) != 2 {
		t.Error("codex has no prompt hooks")
	}

	for _, file := range []string{
		".config/opencode/plugins/fusen.js",
		".pi/agent/extensions/fusen.ts",
		".omp/agent/extensions/fusen.ts",
	} {
		_, statErr := os.Stat(filepath.Join(home, file))
		if statErr != nil {
			t.Errorf("missing %s", file)
		}
	}
}

func TestEveryAgentGetsTheSkillUnderTheNameOfItsFolder(t *testing.T) {
	t.Parallel()
	home := t.TempDir()
	installAll(t, home)
	_, instructions, _ := strings.Cut(string(plugins.Skill(plugins.SkillName)), "\nname: fusen\n")
	for _, folder := range []string{
		".claude/skills/fusen",
		".codex/skills/" + codexSkillName,
		".config/opencode/skills/fusen",
		".pi/agent/skills/fusen",
		".omp/agent/skills/fusen",
		".hermes/skills/fusen",
	} {
		got, err := os.ReadFile(filepath.Join(home, folder, "SKILL.md"))
		if err != nil {
			t.Error(err)
			continue
		}
		want := "---\nname: " + filepath.Base(folder) + "\n" + instructions
		if string(got) != want {
			t.Errorf("%s holds %q, want %q", folder, got, want)
		}
	}
}

func TestInstallNeverTouchesAgentsMD(t *testing.T) {
	t.Parallel()
	const mine = "# Mine\n\nNo tabs.  \n\n"
	const olderNote = "<!-- fusen:begin -->\nopen pages\n<!-- fusen:end -->\n"
	for name, text := range map[string]string{"mine": mine, "with an older fusen's note": mine + olderNote} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			home := t.TempDir()
			file := filepath.Join(home, ".codex", "AGENTS.md")
			writeFile(t, file, text)
			installAll(t, home)
			got, err := os.ReadFile(file)
			if err != nil || string(got) != text {
				t.Errorf("AGENTS.md holds %q (%v), want it as it was", got, err)
			}
			for _, dir := range []string{".config/opencode", ".pi/agent", ".omp/agent"} {
				_, err := os.Stat(filepath.Join(home, dir, "AGENTS.md"))
				if !os.IsNotExist(err) {
					t.Errorf("%s has an AGENTS.md now (%v)", dir, err)
				}
			}
		})
	}
}

// Claude Code writes a hook's fields in its own order when it saves its settings, and other tools add hooks after
// fusen's.
func TestHooksWrittenAgainByOthersAreStillUpToDate(t *testing.T) {
	t.Parallel()
	home := t.TempDir()
	settings := filepath.Join(home, ".claude", "settings.json")
	install(t, Drivers[0], home, "/opt/bin/fusen", false)
	var saved struct {
		Hooks map[string][]any `json:"hooks"`
	}
	readJSON(t, settings, &saved)
	other := map[string]any{"hooks": []any{map[string]any{"type": "command", "command": "say done"}}}
	saved.Hooks["Stop"] = append(append([]any{other}, saved.Hooks["Stop"]...), other)
	want, err := json.Marshal(saved) // a map's fields are written in the order of the alphabet, unlike fusen's
	if err != nil {
		t.Fatal(err)
	}
	err = os.WriteFile(settings, want, 0o600)
	if err != nil {
		t.Fatal(err)
	}

	changes, _ := install(t, Drivers[0], home, "/opt/bin/fusen", false)
	got, err := os.ReadFile(settings)
	if changes.Changed != 0 || err != nil || !bytes.Equal(got, want) {
		t.Errorf("installing again: %+v (%v)\n%s", changes, err, got)
	}

	install(t, Drivers[0], home, "/new/bin/fusen", false)
	var moved hookFile
	readJSON(t, settings, &moved)
	stop := moved.Hooks["Stop"]
	if len(stop) != 3 || stop[1].Hooks[0].Command != "exec /new/bin/fusen hook turn-ended --agent claude" {
		t.Errorf("a fusen elsewhere should take the old one's place: %+v", stop)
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
	hermes := map[string]string{"HERMES_SESSION_ID": "20261222_1", "HERMES_SESSION_KEY": "agent:main:desk"}
	session, agent = FromEnvironment(func(name string) string { return hermes[name] })
	if session != "20261222_1" || agent != "hermes" {
		t.Fatalf("hermes: got %q %q", session, agent)
	}
	opencode := map[string]string{"OPENCODE_SESSION_ID": "ses_1"}
	session, agent = FromEnvironment(func(name string) string { return opencode[name] })
	if session != "ses_1" || agent != "opencode" {
		t.Fatalf("opencode: got %q %q", session, agent)
	}
}

func TestPiSessionVariableNamesTheSessionButNoAgent(t *testing.T) {
	t.Parallel()
	env := map[string]string{"PI_SESSION_ID": "pi-1"}
	session, agent := FromEnvironment(func(name string) string { return env[name] })
	if session != "pi-1" || agent != "" {
		t.Fatalf("got %q %q", session, agent)
	}
	env["FUSEN_SESSION"] = "manual"
	session, _ = FromEnvironment(func(name string) string { return env[name] })
	if session != "manual" {
		t.Fatalf("FUSEN_SESSION should win over PI_SESSION_ID, got %q", session)
	}
}

func TestTheOpenCodePluginKnowsEveryOtherSessionVariable(t *testing.T) {
	t.Parallel()
	home := t.TempDir()
	in := &InstallContext{Home: home, Getenv: func(string) string { return "" }, Executable: "fusen", Changes: &ChangeSet{}}
	driver, _ := Named("opencode")
	_, err := driver.Install(in)
	if err != nil {
		t.Fatal(err)
	}
	plugin, err := os.ReadFile(filepath.Join(home, ".config", "opencode", "plugins", "fusen.js"))
	if err != nil {
		t.Fatal(err)
	}
	want := `["FUSEN_SESSION","PI_SESSION_ID","CLAUDE_CODE_SESSION_ID","CODEX_SESSION_ID","HERMES_SESSION_ID"]`
	if !strings.Contains(string(plugin), want) {
		t.Fatalf("the plugin lacks %s", want)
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
	if len(stop) != 1 || stop[0].Hooks[0].Command != "exec /opt/bin/tg hook turn-ended --agent claude" {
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
	ended := commandHook{Type: "command", Command: "exec /opt/bin/fusen hook turn-ended --agent claude", Timeout: int(TurnEndTimeout.Seconds())}
	listen := commandHook{Type: "command", Command: "exec /opt/bin/fusen hook listen --agent claude", AsyncRewake: true, Timeout: int(ListenTimeout.Seconds())}
	pending := commandHook{Type: "command", Command: "exec /opt/bin/fusen hook pending-comments --agent claude"}
	resumed := listen
	resumed.Command = "exec /opt/bin/fusen hook resumed --agent claude"
	left := ended
	left.Command = "exec /opt/bin/fusen hook session-ended --agent claude"
	want := map[string][]commandHook{
		"SessionStart":     {resumed},
		"SessionEnd":       {left},
		"Stop":             {ended},
		"StopFailure":      {ended},
		"Interrupt":        {ended},
		"UserPromptSubmit": {pending, listen},
	}
	if len(got) != len(want) {
		t.Errorf("events = %v, want %d of them", got, len(want))
	}
	for event, hooks := range want {
		if !slices.Equal(got[event], hooks) {
			t.Errorf("%s hooks = %+v, want %+v", event, got[event], hooks)
		}
	}
	var settings hookFile
	readJSON(t, filepath.Join(home, ".claude", "settings.json"), &settings)
	start := settings.Hooks["SessionStart"]
	if len(start) != 1 || start[0].Matcher != "resume" {
		t.Errorf("only a session opened again may start a listener: %+v", start)
	}
	end := settings.Hooks["SessionEnd"]
	if len(end) != 1 || end[0].Matcher != "clear|resume" {
		t.Errorf("only a session that Claude goes on without may be ended: %+v", end)
	}
}

func TestInstallLeavesOtherSettingsAsTheyWereWritten(t *testing.T) {
	t.Parallel()
	home := t.TempDir()
	file := filepath.Join(home, ".claude", "settings.json")
	theirs := []string{
		`"env": {`,
		`"R&D": "<on>"`,
		`"command": "make lint && say <done>"`,
	}
	err := os.MkdirAll(filepath.Dir(file), 0o700)
	if err != nil {
		t.Fatal(err)
	}
	settings := `{` + theirs[0] + theirs[1] + `}, "hooks": {"Stop": [{"hooks": [{"type": "command", ` + theirs[2] + `}]}]}}`
	err = os.WriteFile(file, []byte(settings), 0o600)
	if err != nil {
		t.Fatal(err)
	}

	install(t, claude, home, "/opt/bin/fusen", false)

	after, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	for _, line := range theirs {
		if !strings.Contains(string(after), line) {
			t.Errorf("%s is gone from the settings:\n%s", line, after)
		}
	}
}

func TestCodexGetsExactlyTheStopAndPromptHooks(t *testing.T) {
	t.Parallel()
	home := t.TempDir()
	install(t, codex, home, "/opt/bin/fusen", false)
	var settings hookFile
	readJSON(t, filepath.Join(home, ".codex", "hooks.json"), &settings)
	got := map[string][]commandHook{}
	for event, groups := range settings.Hooks {
		for _, group := range groups {
			got[event] = append(got[event], group.Hooks...)
		}
	}
	want := map[string][]commandHook{
		"Stop": {{Type: "command", Command: "exec /opt/bin/fusen hook turn-ended --agent codex", Timeout: int(TurnEndTimeout.Seconds())}},
		"UserPromptSubmit": {
			{Type: "command", Command: "exec /opt/bin/fusen hook pending-comments --agent codex"},
			{Type: "command", Command: "exec /opt/bin/fusen hook listen --agent codex"},
		},
	}
	if len(got) != len(want) {
		t.Errorf("codex events = %+v, want %d of them", got, len(want))
	}
	for event, hooks := range want {
		if !slices.Equal(got[event], hooks) {
			t.Errorf("%s hooks = %+v, want %+v", event, got[event], hooks)
		}
	}
}

func TestInstallingReplacesTheRowsOfAFusenElsewhere(t *testing.T) {
	t.Parallel()
	home := t.TempDir()
	writeFile(t, filepath.Join(home, ".claude", "settings.json"), `{"hooks": {
	  "SessionStart": [{"matcher": "startup", "hooks": [{"type": "command", "command": "say hello"}]}],
	  "Stop": [
	    {"hooks": [{"type": "command", "command": "say done"}]},
	    {"hooks": [{"type": "command", "command": "/old/bin/fusen hook turn-ended --agent claude", "asyncRewake": true, "timeout": 86400}]}
	  ],
	  "StopFailure": [{"hooks": [{"type": "command", "command": "/old/bin/fusen hook turn-ended --agent claude", "asyncRewake": true, "timeout": 86400}]}],
	  "Interrupt": [
	    {"hooks": [{"type": "command", "command": "say stopped"}]},
	    {"hooks": [{"type": "command", "command": "/old/bin/fusen hook session-ended", "timeout": 10}]}
	  ],
	  "UserPromptSubmit": [
	    {"hooks": [{"type": "command", "command": "say typed"}]},
	    {"hooks": [{"type": "command", "command": "/old/bin/fusen hook pending-comments --agent claude"}, {"type": "command", "command": "/old/bin/fusen hook listen --agent claude", "asyncRewake": true}]}
	  ]
	}}`)
	writeFile(t, filepath.Join(home, ".codex", "hooks.json"), `{"hooks": {
	  "Stop": [{"hooks": [{"type": "command", "command": "/old/bin/fusen hook turn-ended --agent codex", "timeout": 3600, "statusMessage": "Waiting for your fusen comments"}]}],
	  "UserPromptSubmit": [{"hooks": [{"type": "command", "command": "/old/bin/fusen hook pending-comments --agent codex"}]}]
	}}`)

	changes, _ := install(t, claude, home, "/opt/bin/fusen", false)
	if !changes.Found || changes.Changed == 0 {
		t.Errorf("upgrade: found %v, %d changed; want found and changed", changes.Found, changes.Changed)
	}
	got := claudeHooks(t, home)
	commands := func(event string) []string {
		out := make([]string, 0, len(got[event]))
		for _, hook := range got[event] {
			out = append(out, hook.Command)
		}
		return out
	}
	for event, want := range map[string][]string{
		"Stop":             {"say done", "exec /opt/bin/fusen hook turn-ended --agent claude"},
		"StopFailure":      {"exec /opt/bin/fusen hook turn-ended --agent claude"},
		"Interrupt":        {"say stopped", "exec /opt/bin/fusen hook turn-ended --agent claude"},
		"UserPromptSubmit": {"say typed", "exec /opt/bin/fusen hook pending-comments --agent claude", "exec /opt/bin/fusen hook listen --agent claude"},
		"SessionStart":     {"say hello", "exec /opt/bin/fusen hook resumed --agent claude"},
	} {
		if !slices.Equal(commands(event), want) {
			t.Errorf("%s = %v, want %v", event, commands(event), want)
		}
	}
	var settings hookFile
	readJSON(t, filepath.Join(home, ".claude", "settings.json"), &settings)
	start := settings.Hooks["SessionStart"]
	if len(start) != 2 || start[0].Matcher != "startup" || start[1].Matcher != "resume" {
		t.Errorf("the user's matcher must stay with the user's hook: %+v", start)
	}
	again, _ := install(t, claude, home, "/opt/bin/fusen", false)
	if again.Changed != 0 {
		t.Errorf("the second install changed something: %v", again.Log)
	}

	install(t, codex, home, "/opt/bin/fusen", false)
	raw, err := os.ReadFile(filepath.Join(home, ".codex", "hooks.json"))
	if err != nil {
		t.Fatal(err)
	}
	for _, old := range []string{"/old/bin", "statusMessage"} {
		if strings.Contains(string(raw), old) {
			t.Errorf("codex still has %q:\n%s", old, raw)
		}
	}
}

func TestOnlyClaudeCanTellAHeadlessRunFromItsEnvironment(t *testing.T) {
	t.Parallel()
	env := func(value string) func(string) string {
		return func(name string) string {
			if name == "CLAUDE_CODE_SESSION_ATTENDED" {
				return value
			}
			return ""
		}
	}
	for _, driver := range Drivers {
		canTell := driver.Name == "claude"
		got := driver.Unattended(env("0"))
		if got != canTell {
			t.Errorf("%s: unattended with the variable at 0 = %v, want %v", driver.Name, got, canTell)
		}
		if driver.Unattended(env("1")) || driver.Unattended(env("")) {
			t.Errorf("%s: an attended run counts as unattended", driver.Name)
		}
	}
}
