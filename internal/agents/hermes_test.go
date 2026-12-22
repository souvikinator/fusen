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
    - fusen
  entries:
    fusen:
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
			"plugins:\n  enabled:\n    - fusen\n  entries:\n    fusen:\n      allow_gateway_injection: true\n  # nothing yet\nmodel: x\n",
		},
		"other plugins, a list on lines of its own": {
			"plugins:\n  # how long a clone may take\n  clone_timeout_seconds: 300\n\n  enabled:\n    # vendor\n    - google   # default\n  disabled: []\n",
			"plugins:\n  entries:\n    fusen:\n      allow_gateway_injection: true\n  # how long a clone may take\n  clone_timeout_seconds: 300\n\n  enabled:\n    - fusen\n    # vendor\n    - google   # default\n  disabled: []\n",
		},
		"a list as wide as its key": {
			"plugins:\n    enabled:\n    - google\n    entries:\n        google: {x: 1}\n",
			"plugins:\n    enabled:\n    - fusen\n    - google\n    entries:\n        fusen:\n          allow_gateway_injection: true\n        google: {x: 1}\n",
		},
		"an inline list": {
			"plugins:\n  enabled: [google, weixin] # mine\n",
			"plugins:\n  entries:\n    fusen:\n      allow_gateway_injection: true\n  enabled: [fusen, google, weixin] # mine\n",
		},
		"an empty inline list": {
			"a: 1\nplugins:\n  enabled: []\n",
			"a: 1\nplugins:\n  entries:\n    fusen:\n      allow_gateway_injection: true\n  enabled: [fusen]\n",
		},
		"enabled, but not allowed to start turns": {
			"plugins:\n  enabled:\n    - fusen\n  entries:\n    fusen:\n      note: hi\n",
			"plugins:\n  enabled:\n    - fusen\n  entries:\n    fusen:\n      allow_gateway_injection: true\n      note: hi\n",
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
		"with hermes plugins disable": "plugins:\n  enabled: []\n  disabled:\n    - fusen\n",
		"by taking its permission":    "plugins:\n  enabled:\n    - fusen\n  entries:\n    fusen:\n      allow_gateway_injection: false\n",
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
		"not YAML":            "plugins: [\n",
		"not settings":        "- a\n- b\n",
		"plugins inline":      "plugins: {enabled: [google]}\n",
		"plugins not a map":   "plugins: yes please\n",
		"enabled not a list":  "plugins:\n  enabled: google\n",
		"entries all inline":  "plugins:\n  enabled: [fusen]\n  entries: {google: {x: 1}}\n",
		"an odd fusen entry":  "plugins:\n  entries:\n    fusen: hello\n",
		"an odd permission":   "plugins:\n  entries:\n    fusen:\n      allow_gateway_injection: maybe\n",
		"settings all inline": "{model: x}\n",
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			file := filepath.Join(t.TempDir(), "config.yaml")
			writeFile(t, file, config)
			_, err := (&ChangeSet{}).HermesPlugin(file)
			if !errors.Is(err, errHermesConfig) || !strings.Contains(err.Error(), "hermes plugins enable fusen") {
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
	plugin, err := os.ReadFile(filepath.Join(dir, "plugins", "fusen", "__init__.py"))
	if err != nil {
		t.Fatal(err)
	}
	text := string(plugin)
	if !strings.Contains(text, `FUSEN = "/opt/fusen bin/fusen"`) || !strings.Contains(text, `AGENT = "hermes"`) || strings.Contains(text, "__FUSEN") {
		t.Errorf("the plugin doesn't name its binary and agent:\n%s", text[:min(len(text), 1200)])
	}
	for _, file := range []string{"plugins/fusen/plugin.yaml", "skills/fusen/SKILL.md"} {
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
