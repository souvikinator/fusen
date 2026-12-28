package agents

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const hermesOn = `plugins:
  enabled:
    - fusen-bridge
  entries:
    fusen-bridge:
      allow_gateway_injection: true
`

func TestHermesConfigGainsOnlyFusensLines(t *testing.T) {
	t.Parallel()
	cases := map[string]struct{ config, want string }{
		"no config yet": {"", hermesOn},
		"only comments": {"# mine\n", "# mine\n" + hermesOn},
		"no plugins": {
			"model:\n  default: x # keep\n\n\ncron: {}",
			"model:\n  default: x # keep\n\n\ncron: {}\n" + hermesOn,
		},
		"plugins with nothing in it": {
			"plugins:\n  # nothing yet\nmodel: x\n",
			"plugins:\n  enabled:\n    - fusen-bridge\n  entries:\n    fusen-bridge:\n      allow_gateway_injection: true\n  # nothing yet\nmodel: x\n",
		},
		"other plugins, a list on lines of its own": {
			"plugins:\n  # how long a clone may take\n  clone_timeout_seconds: 300\n\n  enabled:\n    # vendor\n    - google   # default\n  disabled: []\n",
			"plugins:\n  entries:\n    fusen-bridge:\n      allow_gateway_injection: true\n  # how long a clone may take\n  clone_timeout_seconds: 300\n\n  enabled:\n    - fusen-bridge\n    # vendor\n    - google   # default\n  disabled: []\n",
		},
		"a list as wide as its key": {
			"plugins:\n    enabled:\n    - google\n    entries:\n        google: {x: 1}\n",
			"plugins:\n    enabled:\n    - fusen-bridge\n    - google\n    entries:\n        fusen-bridge:\n          allow_gateway_injection: true\n        google: {x: 1}\n",
		},
		"an inline list": {
			"plugins:\n  enabled: [google, weixin] # mine\n",
			"plugins:\n  entries:\n    fusen-bridge:\n      allow_gateway_injection: true\n  enabled: [fusen-bridge, google, weixin] # mine\n",
		},
		"an empty inline list": {
			"a: 1\nplugins:\n  enabled: []\n",
			"a: 1\nplugins:\n  entries:\n    fusen-bridge:\n      allow_gateway_injection: true\n  enabled: [fusen-bridge]\n",
		},
		"enabled, but not allowed to start turns": {
			"plugins:\n  enabled:\n    - fusen-bridge\n  entries:\n    fusen-bridge:\n      note: hi\n",
			"plugins:\n  enabled:\n    - fusen-bridge\n  entries:\n    fusen-bridge:\n      allow_gateway_injection: true\n      note: hi\n",
		},
		"what `hermes plugins remove` leaves behind": {
			"plugins:\n  enabled: []\n  entries: {}\n_config_version: 60\n",
			"plugins:\n  enabled: [fusen-bridge]\n  entries: {fusen-bridge: {allow_gateway_injection: true}}\n_config_version: 60\n",
		},
		"inline entries": {
			"plugins:\n  enabled: [fusen-bridge]\n  entries: {google: {x: 1}}\n",
			"plugins:\n  enabled: [fusen-bridge]\n  entries: {fusen-bridge: {allow_gateway_injection: true}, google: {x: 1}}\n",
		},
		"inline plugins": {
			"plugins: {clone_timeout_seconds: 300}\n",
			"plugins: {enabled: [fusen-bridge], entries: {fusen-bridge: {allow_gateway_injection: true}}, clone_timeout_seconds: 300}\n",
		},
		"inline settings": {
			"{model: x}\n",
			"{plugins: {enabled: [fusen-bridge], entries: {fusen-bridge: {allow_gateway_injection: true}}}, model: x}\n",
		},
		"already on": {hermesOn, hermesOn},
	}
	for name, c := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			file := filepath.Join(t.TempDir(), "config.yaml")
			writeFile(t, file, c.config)
			off, err := (&ChangeSet{}).HermesPlugin(file)
			if err != nil || off {
				t.Fatalf("off %v, err %v", off, err)
			}
			got, err := os.ReadFile(file)
			if err != nil || string(got) != c.want {
				t.Errorf("got (%v):\n%s\nwant:\n%s", err, got, c.want)
			}
		})
	}
}

func TestAHermesPluginSomebodySwitchedOffStaysOff(t *testing.T) {
	t.Parallel()
	for name, config := range map[string]string{
		"with hermes plugins disable": "plugins:\n  enabled: []\n  disabled:\n    - fusen-bridge\n",
		"by taking its permission":    "plugins:\n  enabled:\n    - fusen-bridge\n  entries:\n    fusen-bridge:\n      allow_gateway_injection: false\n",
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			home := t.TempDir()
			file := filepath.Join(home, ".hermes", "config.yaml")
			writeFile(t, file, config)
			_, note := install(t, hermes, home, "/opt/bin/fusen", false)
			got, err := os.ReadFile(file)
			if err != nil || string(got) != config {
				t.Errorf("config.yaml changed (%v):\n%s", err, got)
			}
			if !strings.Contains(note, "switched off") {
				t.Errorf("install didn't say the plugin is off: %q", note)
			}
		})
	}
}

func TestAHermesConfigFusenCantAddToIsLeftAlone(t *testing.T) {
	t.Parallel()
	for name, config := range map[string]string{
		"not YAML":           "plugins: [\n",
		"not settings":       "- a\n- b\n",
		"plugins not a map":  "plugins: yes please\n",
		"enabled not a list": "plugins:\n  enabled: google\n",
		"entries elsewhere":  "mine: &mine {google: {x: 1}}\nplugins:\n  entries: *mine\n",
		"an odd fusen entry": "plugins:\n  entries:\n    fusen-bridge: hello\n",
		"an odd permission":  "plugins:\n  entries:\n    fusen-bridge:\n      allow_gateway_injection: maybe\n",
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			file := filepath.Join(t.TempDir(), "config.yaml")
			writeFile(t, file, config)
			_, err := (&ChangeSet{}).HermesPlugin(file)
			if !errors.Is(err, errHermesConfig) || !strings.Contains(err.Error(), "hermes plugins enable fusen-bridge") {
				t.Errorf("err = %v, want it to say how to switch the plugin on", err)
			}
			got, readErr := os.ReadFile(file)
			if readErr != nil || string(got) != config {
				t.Errorf("the file changed (%v):\n%s", readErr, got)
			}
		})
	}
}

func TestInstallGivesHermesThePluginAndTheSkill(t *testing.T) {
	t.Parallel()
	home := t.TempDir()
	install(t, hermes, home, "/opt/fusen bin/fusen", false)
	dir := filepath.Join(home, ".hermes")
	plugin, err := os.ReadFile(filepath.Join(dir, "plugins", "fusen-bridge", "__init__.py"))
	if err != nil {
		t.Fatal(err)
	}
	text := string(plugin)
	if !strings.Contains(text, `FUSEN = "/opt/fusen bin/fusen"`) || !strings.Contains(text, `AGENT = "hermes"`) || strings.Contains(text, "__FUSEN") {
		t.Errorf("the plugin doesn't name its binary and agent:\n%s", text[:min(len(text), 1200)])
	}
	for _, file := range []string{"plugins/fusen-bridge/plugin.yaml", "skills/fusen/SKILL.md"} {
		_, statErr := os.Stat(filepath.Join(dir, file))
		if statErr != nil {
			t.Errorf("missing %s", file)
		}
	}
	config, err := os.ReadFile(filepath.Join(dir, "config.yaml"))
	if err != nil || string(config) != hermesOn {
		t.Errorf("config.yaml (%v):\n%s", err, config)
	}
}

func TestInstallLeavesAnotherHermesPluginCalledFusenAlone(t *testing.T) {
	t.Parallel()
	home := t.TempDir()
	dir := filepath.Join(home, ".hermes")
	stickyNotes := map[string]string{
		filepath.Join(dir, "plugins", "fusen", "plugin.yaml"): "name: fusen\nversion: '1.1.0'\ndescription: Notes pinned to conversations.\n",
		filepath.Join(dir, "plugins", "fusen", "__init__.py"): "NOTES = True\n",
	}
	for file, content := range stickyNotes {
		writeFile(t, file, content)
	}
	writeFile(t, filepath.Join(dir, "config.yaml"), "plugins:\n  enabled:\n    - fusen\n")

	before, _ := install(t, hermes, home, "/opt/bin/fusen", true)
	install(t, hermes, home, "/opt/bin/fusen", false)
	after, _ := install(t, hermes, home, "/opt/bin/fusen", true)

	if before.Found || !after.Found || after.Changed != 0 {
		t.Errorf("found before %v and after %v, still to change: %v", before.Found, after.Found, after.Log)
	}
	for file, want := range stickyNotes {
		got, err := os.ReadFile(file)
		if err != nil || string(got) != want {
			t.Errorf("%s holds %q (%v), want %q", file, got, err, want)
		}
	}
	manifest, err := os.ReadFile(filepath.Join(dir, "plugins", "fusen-bridge", "plugin.yaml"))
	if err != nil || !strings.HasPrefix(string(manifest), "name: fusen-bridge\n") {
		t.Errorf("fusen's own plugin (%v):\n%s", err, manifest)
	}
	const want = `plugins:
  entries:
    fusen-bridge:
      allow_gateway_injection: true
  enabled:
    - fusen-bridge
    - fusen
`
	config, err := os.ReadFile(filepath.Join(dir, "config.yaml"))
	if err != nil || string(config) != want {
		t.Errorf("config.yaml (%v):\n%s", err, config)
	}
}
