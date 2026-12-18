package agents

import (
	"bytes"
	_ "embed"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"

	"github.com/souvikinator/fusen/internal/safefile"
)

var (
	//go:embed skill/SKILL.md
	skillFile []byte
	//go:embed opencode/plugin.js
	opencodePlugin []byte
	//go:embed pi/extension.ts
	piExtension []byte
)

// InstallContext is what a driver's install gets.
type InstallContext struct {
	Home       string
	Getenv     func(string) string
	Executable string
	Version    string
	Changes    *ChangeSet
}

func (in *InstallContext) dir(variable string, fallback ...string) string {
	value := in.Getenv(variable)
	if value != "" {
		return value
	}
	return filepath.Join(append([]string{in.Home}, fallback...)...)
}

func (in *InstallContext) promptHook() commandHook {
	return commandHook{Type: commandHookType, Command: hookCommand(in.Executable, "prompt", "")}
}

var claude = Driver{
	Name:             "claude",
	Label:            "Claude Code",
	SessionVariables: []string{"CLAUDE_CODE_SESSION_ID"},
	Delivery:         DeliverByExitCode,
	configDir:        func(in *InstallContext) string { return in.dir("CLAUDE_CONFIG_DIR", ".claude") },
	install: func(in *InstallContext, dir string) (string, error) {
		stop := commandHook{
			Type:        commandHookType,
			Command:     hookCommand(in.Executable, "stop", "claude"),
			AsyncRewake: true,
			Timeout:     int(ListenTimeout.Seconds()),
		}
		interrupt := commandHook{
			Type:    commandHookType,
			Command: hookCommand(in.Executable, "interrupt", ""),
			Timeout: int(InterruptTimeout.Seconds()),
		}
		rows := []hookRow{
			{"Stop", stop},
			{"StopFailure", stop},
			{"UserPromptSubmit", in.promptHook()},
			{"Interrupt", interrupt},
		}
		err := in.Changes.Hooks(filepath.Join(dir, "settings.json"), rows)
		if err != nil {
			return "", err
		}
		err = in.Changes.Write(filepath.Join(dir, "skills", "fusen", "SKILL.md"), skillFile)
		if err != nil {
			return "", err
		}
		return "Restart Claude Code sessions to pick up the hooks.", nil
	},
}

var hooksTurnedOff = regexp.MustCompile(`(?m)^\s*(?:codex_)?hooks\s*=\s*false`)

func codexDir(in *InstallContext) string { return in.dir("CODEX_HOME", ".codex") }

var codex = Driver{
	Name:             "codex",
	Label:            "Codex",
	SessionVariables: []string{"CODEX_SESSION_ID"},
	Delivery:         DeliverByWaker,
	WakeVia:          "Codex's app-server daemon",
	configDir:        codexDir,
	waker: func(in *InstallContext) Waker {
		return codexWaker{home: codexDir(in), version: in.Version, busyGrace: busyGrace}
	},
	install: func(in *InstallContext, dir string) (string, error) {
		stop := commandHook{
			Type:          commandHookType,
			Command:       hookCommand(in.Executable, "stop", "codex"),
			Timeout:       int(HoldTimeout.Seconds()),
			StatusMessage: "Waiting for your fusen comments · model idle, no tokens used · Esc to chat, Finish in fusen to end",
		}
		rows := []hookRow{{"Stop", stop}, {"UserPromptSubmit", in.promptHook()}}
		err := in.Changes.Hooks(filepath.Join(dir, "hooks.json"), rows)
		if err != nil {
			return "", err
		}
		err = in.Changes.Instructions(filepath.Join(dir, "AGENTS.md"), skillFile)
		if err != nil {
			return "", err
		}
		configFile := filepath.Join(dir, "config.toml")
		config, _, err := safefile.Read(configFile)
		if err != nil {
			return "", err
		}
		if hooksTurnedOff.Match(config) {
			return "Hooks look switched off in " + configFile + " (hooks = false): switch them on, or Codex won't hear your comments. Then restart Codex sessions.", nil
		}
		return "Restart Codex sessions to pick up the hooks.", nil
	},
}

var opencode = Driver{
	Name:             "opencode",
	Label:            "OpenCode",
	Delivery:         DeliverByPlugin,
	SessionVariables: nil,
	configDir: func(in *InstallContext) string {
		return filepath.Join(in.dir("XDG_CONFIG_HOME", ".config"), "opencode")
	},
	install: func(in *InstallContext, dir string) (string, error) {
		err := installPlugin(in, dir, "plugins", "fusen.js", opencodePlugin, "opencode")
		if err != nil {
			return "", err
		}
		return "Restart OpenCode to load the plugin.", nil
	},
}

const (
	executablePlaceholder = `'__FUSEN_EXECUTABLE__'`
	agentPlaceholder      = `'__FUSEN_AGENT__'`
)

func fillPlaceholders(template []byte, executable, agent string) ([]byte, error) {
	for placeholder, value := range map[string]string{executablePlaceholder: executable, agentPlaceholder: agent} {
		quoted, err := json.Marshal(value)
		if err != nil {
			return nil, fmt.Errorf("quote %q: %w", value, err)
		}
		template = bytes.ReplaceAll(template, []byte(placeholder), quoted)
	}
	return template, nil
}

func installPlugin(in *InstallContext, dir, kind, file string, template []byte, agent string) error {
	plugin, err := fillPlaceholders(template, in.Executable, agent)
	if err != nil {
		return fmt.Errorf("write the %s plugin: %w", agent, err)
	}
	err = in.Changes.Write(filepath.Join(dir, kind, file), plugin)
	if err != nil {
		return err
	}
	return in.Changes.Instructions(filepath.Join(dir, "AGENTS.md"), skillFile)
}

var pi = Driver{
	Name:             "pi",
	Label:            "Pi",
	Delivery:         DeliverByPlugin,
	SessionVariables: nil,
	configDir:        func(in *InstallContext) string { return in.dir("PI_CODING_AGENT_DIR", ".pi", "agent") },
	install: func(in *InstallContext, dir string) (string, error) {
		err := installPlugin(in, dir, "extensions", "fusen.ts", piExtension, "pi")
		if err != nil {
			return "", err
		}
		return "Restart pi (or run /reload) to load the extension.", nil
	},
}

var omp = Driver{
	Name:             "omp",
	Label:            "oh-my-pi",
	Delivery:         DeliverByPlugin,
	SessionVariables: nil,
	configDir:        func(in *InstallContext) string { return filepath.Join(in.Home, ".omp", "agent") },
	install: func(in *InstallContext, dir string) (string, error) {
		err := installPlugin(in, dir, "extensions", "fusen.ts", piExtension, "omp")
		if err != nil {
			return "", err
		}
		return "Restart omp to load the extension.", nil
	},
}

// Install wires fusen into the driver's agent.
func (d Driver) Install(in *InstallContext) (note string, err error) {
	return d.install(in, d.configDir(in))
}

// Present reports whether the agent's config folder exists.
func (d Driver) Present(in *InstallContext) bool {
	_, err := os.Stat(d.configDir(in))
	return err == nil
}
