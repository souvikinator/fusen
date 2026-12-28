package agents

import (
	"errors"
	"fmt"
	"slices"

	"go.yaml.in/yaml/v3"

	"github.com/souvikinator/fusen/internal/safefile"
)

const hermesPluginName = "fusen-bridge"

var errHermesConfig = errors.New("fusen can't add its plugin to it: run `hermes plugins enable " + hermesPluginName + "` and " +
	"`hermes config set plugins.entries." + hermesPluginName + ".allow_gateway_injection true` instead")

// hermesSettings is the part of Hermes' config.yaml that says which plugins run and what they may do.
type hermesSettings struct {
	Plugins struct {
		Enabled  []string             `yaml:"enabled"`
		Disabled []string             `yaml:"disabled"`
		Entries  map[string]yaml.Node `yaml:"entries"`
	} `yaml:"plugins"`
}

// hermesSwitch is whether Hermes runs fusen's plugin and lets it start turns. A plugin needs both, and a
// person can switch either off.
type hermesSwitch struct {
	enabled, disabled bool
	mayStartTurns     *bool
}

func (s hermesSwitch) isOn() bool { return s.enabled && s.mayStartTurns != nil && *s.mayStartTurns }

func (s hermesSwitch) isOff() bool { return s.disabled || s.mayStartTurns != nil && !*s.mayStartTurns }

func readHermesSwitch(config []byte) (hermesSwitch, error) {
	var settings hermesSettings
	err := yaml.Unmarshal(config, &settings)
	if err != nil {
		return hermesSwitch{}, fmt.Errorf("read the plugin settings: %w", err)
	}
	var entry struct {
		MayStartTurns *bool `yaml:"allow_gateway_injection"`
	}
	node, ok := settings.Plugins.Entries[hermesPluginName]
	if ok {
		err = node.Decode(&entry)
		if err != nil {
			return hermesSwitch{}, fmt.Errorf("read fusen's plugin settings: %w", err)
		}
	}
	return hermesSwitch{
		enabled:       slices.Contains(settings.Plugins.Enabled, hermesPluginName),
		disabled:      slices.Contains(settings.Plugins.Disabled, hermesPluginName),
		mayStartTurns: entry.MayStartTurns,
	}, nil
}

// HermesPlugin switches fusen's plugin on in Hermes' config.yaml. A plugin somebody switched off stays off, which it
// reports.
func (c *ChangeSet) HermesPlugin(file string) (off bool, err error) {
	old, exists, err := safefile.Read(file)
	if err != nil {
		return false, err
	}
	before, err := readHermesSwitch(old)
	if err != nil {
		return false, fmt.Errorf("%s: %w: %w", file, errHermesConfig, err)
	}
	c.Found = c.Found || before.enabled || before.disabled || before.mayStartTurns != nil
	if before.isOff() || before.isOn() {
		return before.isOff(), c.replace(file, old, exists, old)
	}
	content, err := switchedOn(old, before)
	if err != nil {
		return false, fmt.Errorf("%s: %w: %w", file, errHermesConfig, err)
	}
	return false, c.replace(file, old, exists, content)
}

func switchedOn(config []byte, before hermesSwitch) ([]byte, error) {
	var err error
	if before.mayStartTurns == nil {
		config, err = addYAML(config, []string{"plugins", "entries", hermesPluginName}, "allow_gateway_injection: true")
		if err != nil {
			return nil, err
		}
	}
	if !before.enabled {
		config, err = addYAML(config, []string{"plugins", "enabled"}, "- "+hermesPluginName)
		if err != nil {
			return nil, err
		}
	}
	after, err := readHermesSwitch(config)
	if err != nil {
		return nil, err
	}
	if !after.isOn() {
		return nil, errYAMLLayout
	}
	return config, nil
}
