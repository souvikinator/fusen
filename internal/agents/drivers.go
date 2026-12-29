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
	"github.com/souvikinator/fusen/plugins"
)

var (
	//go:embed opencode/plugin.js
	opencodePlugin []byte
	//go:embed pi/extension.ts
	piExtension []byte
	//go:embed hermes/plugin.py
	hermesPlugin []byte
	//go:embed hermes/plugin.yaml
	hermesManifest []byte
)

// InstallContext is what a driver's install gets.
type InstallContext struct {
	Home       string
	Getenv     func(string) string
	Executable string
	Version    string
	Changes    *ChangeSet
	// foreignSessionVariables are sessionVariablesNotOf the driver being installed, set by Driver.Install.
	foreignSessionVariables []string
}

func (in *InstallContext) dir(variable string, fallback ...string) string {
	value := in.Getenv(variable)
	if value != "" {
		return value
	}
	return filepath.Join(append([]string{in.Home}, fallback...)...)
}

// plainHook is a hook that runs to the end and says nothing to the agent but its output.
func (in *InstallContext) plainHook(event, agent string) commandHook {
	return commandHook{Type: commandHookType, Command: hookCommand(in.Executable, event, agent)}
}

// wakingHook waits in the background and wakes the agent with its exit code.
func (in *InstallContext) wakingHook(event, agent string) commandHook {
	waking := in.plainHook(event, agent)
	waking.AsyncRewake = true
	waking.Timeout = int(ListenTimeout.Seconds())
	return waking
}

// signalHook only tells fusen that something ended, so it gets a short timeout.
func (in *InstallContext) signalHook(event, agent string) commandHook {
	signal := in.plainHook(event, agent)
	signal.Timeout = int(TurnEndTimeout.Seconds())
	return signal
}

var claude = Driver{
	Name:             "claude",
	Label:            "Claude Code",
	SessionVariables: []string{"CLAUDE_CODE_SESSION_ID"},
	Delivery:         DeliverByExitCode,
	// Claude sets it to 0 in print mode (`claude -p`), which waits for its async hooks to exit.
	UnattendedWhen: func(getenv func(string) string) bool { return getenv("CLAUDE_CODE_SESSION_ATTENDED") == "0" },
	health:         claudeHealth,
	configDir:      func(in *InstallContext) string { return in.dir("CLAUDE_CONFIG_DIR", ".claude") },
	install: func(in *InstallContext, dir string) (string, error) {
		// A listener wakes the agent by exit code, from the background. Interrupt can't run
		// background hooks, which is fine: it only signals that the turn ended. A session that is
		// opened again (the desktop app shuts down idle ones) runs no turn, but its listener is gone.
		// /clear and /resume go on with another session in the same process, and the listener would stay behind.
		ended := in.signalHook("turn-ended", "claude")
		rows := []hookRow{
			{event: promptEvent, hook: in.plainHook("pending-comments", "claude")},
			{event: promptEvent, hook: in.wakingHook("listen", "claude")},
			{event: "SessionStart", matcher: "resume", hook: in.wakingHook("resumed", "claude")},
			{event: "SessionEnd", matcher: "clear|resume", hook: in.signalHook("session-ended", "claude")},
			{event: "Stop", hook: ended},
			{event: "StopFailure", hook: ended},
			{event: "Interrupt", hook: ended},
		}
		err := in.Changes.Hooks(filepath.Join(dir, "settings.json"), rows)
		if err != nil {
			return "", err
		}
		err = in.Changes.Skill(dir, plugins.SkillName)
		if err != nil {
			return "", err
		}
		return "Restart Claude Code sessions to pick up the hooks.", nil
	},
}

var hooksTurnedOff = regexp.MustCompile(`(?m)^\s*(?:codex_)?hooks\s*=\s*false`)

// promptEvent is the hook that runs when a turn starts from a typed prompt.
const promptEvent = "UserPromptSubmit"

const codexSkillName = "html-pages-reports-and-mockups-with-fusen"

func codexDir(in *InstallContext) string { return in.dir("CODEX_HOME", ".codex") }

var codex = Driver{
	Name:             "codex",
	Label:            "Codex",
	SessionVariables: []string{"CODEX_SESSION_ID"},
	Delivery:         DeliverByWaker,
	WakeVia:          "Codex's app-server daemon, or Codex's queue in the Codex app",
	configDir:        codexDir,
	health:           codexHealth,
	queue:            codexAppQueue,
	waker: func(in *InstallContext) Waker {
		return codexWaker{home: codexDir(in), version: in.Version, busyGrace: busyGrace}
	},
	install: func(in *InstallContext, dir string) (string, error) {
		rows := []hookRow{
			{event: promptEvent, hook: in.plainHook("pending-comments", "codex")},
			{event: promptEvent, hook: in.plainHook("listen", "codex")},
			{event: "Stop", hook: in.signalHook("turn-ended", "codex")},
		}
		err := in.Changes.Hooks(filepath.Join(dir, "hooks.json"), rows)
		if err != nil {
			return "", err
		}
		err = in.Changes.Skill(dir, codexSkillName)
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
		return "Restart Codex sessions to pick up the hooks. In the Codex app, trust them in Settings > Hooks, or it won't run them.", nil
	},
}

var opencode = Driver{
	Name:  "opencode",
	Label: "OpenCode",
	// Set by OpenCode 2. In OpenCode 1, fusen's plugin sets FUSEN_SESSION.
	SessionVariables: []string{"OPENCODE_SESSION_ID"},
	Delivery:         DeliverByPlugin,
	configDir: func(in *InstallContext) string {
		return filepath.Join(in.dir("XDG_CONFIG_HOME", ".config"), "opencode")
	},
	install: func(in *InstallContext, dir string) (string, error) {
		err := installPlugin(in, dir, "plugins", "fusen.js", opencodePlugin, "opencode")
		if err != nil {
			return "", err
		}
		return "Restart OpenCode to load the plugin. OpenCode 2 keeps it in its background service: run `opencode service restart`, which also stops any turn in progress.", nil
	},
}

const (
	executablePlaceholder = `'__FUSEN_EXECUTABLE__'`
	agentPlaceholder      = `'__FUSEN_AGENT__'`
	// Only OpenCode's plugin has this one.
	foreignVariablesPlaceholder = `'__FUSEN_FOREIGN_SESSION_VARIABLES__'`
)

func fillPlaceholders(template []byte, executable, agent string, foreignVariables []string) ([]byte, error) {
	values := map[string]any{
		executablePlaceholder:       executable,
		agentPlaceholder:            agent,
		foreignVariablesPlaceholder: foreignVariables,
	}
	for placeholder, value := range values {
		quoted, err := json.Marshal(value)
		if err != nil {
			return nil, fmt.Errorf("quote %q: %w", value, err)
		}
		template = bytes.ReplaceAll(template, []byte(placeholder), quoted)
	}
	return template, nil
}

func installPlugin(in *InstallContext, dir, kind, file string, template []byte, agent string) error {
	plugin, err := fillPlaceholders(template, in.Executable, agent, in.foreignSessionVariables)
	if err != nil {
		return fmt.Errorf("write the %s plugin: %w", agent, err)
	}
	err = in.Changes.Write(filepath.Join(dir, kind, file), plugin)
	if err != nil {
		return err
	}
	return in.Changes.Skill(dir, plugins.SkillName)
}

var pi = Driver{
	Name:      "pi",
	Label:     "Pi",
	Delivery:  DeliverByPlugin,
	configDir: func(in *InstallContext) string { return in.dir("PI_CODING_AGENT_DIR", ".pi", "agent") },
	install: func(in *InstallContext, dir string) (string, error) {
		err := installPlugin(in, dir, "extensions", "fusen.ts", piExtension, "pi")
		if err != nil {
			return "", err
		}
		return "Restart pi (or run /reload) to load the extension.", nil
	},
}

var omp = Driver{
	Name:      "omp",
	Label:     "oh-my-pi",
	Delivery:  DeliverByPlugin,
	configDir: func(in *InstallContext) string { return filepath.Join(in.Home, ".omp", "agent") },
	install: func(in *InstallContext, dir string) (string, error) {
		err := installPlugin(in, dir, "extensions", "fusen.ts", piExtension, "omp")
		if err != nil {
			return "", err
		}
		return "Restart omp to load the extension.", nil
	},
}

var hermes = Driver{
	Name:             "hermes",
	Label:            "Hermes",
	SessionVariables: []string{"HERMES_SESSION_ID"},
	Delivery:         DeliverByPlugin,
	configDir:        func(in *InstallContext) string { return in.dir("HERMES_HOME", ".hermes") },
	install: func(in *InstallContext, dir string) (string, error) {
		plugin, err := fillPlaceholders(hermesPlugin, in.Executable, "hermes", in.foreignSessionVariables)
		if err != nil {
			return "", fmt.Errorf("write the hermes plugin: %w", err)
		}
		err = in.Changes.Write(filepath.Join(dir, "plugins", hermesPluginName, "__init__.py"), plugin)
		if err != nil {
			return "", err
		}
		err = in.Changes.Write(filepath.Join(dir, "plugins", hermesPluginName, "plugin.yaml"), hermesManifest)
		if err != nil {
			return "", err
		}
		err = in.Changes.Skill(dir, plugins.SkillName)
		if err != nil {
			return "", err
		}
		configFile := filepath.Join(dir, "config.yaml")
		off, err := in.Changes.HermesPlugin(configFile)
		if err != nil {
			return "", err
		}
		if off {
			return "fusen's plugin is switched off in " + configFile + ": switch it on, or Hermes won't hear your comments. Then restart Hermes.", nil
		}
		return "Restart Hermes to load the plugin.", nil
	},
}

// Install wires fusen into the driver's agent.
func (d Driver) Install(in *InstallContext) (note string, err error) {
	in.foreignSessionVariables = sessionVariablesNotOf(d)
	return d.install(in, d.configDir(in))
}

// Present reports whether the agent's config folder exists.
func (d Driver) Present(in *InstallContext) bool {
	_, err := os.Stat(d.configDir(in))
	return err == nil
}
