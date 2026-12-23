package agents

import (
	"encoding/json"
	"fmt"
	"path"
	"regexp"
	"slices"
	"strings"
	"time"
)

// How long an agent lets each hook run before it kills it.
const (
	// ListenTimeout is for the background listener.
	ListenTimeout = 24 * time.Hour
	// TurnEndTimeout is for the hooks that only signal that a turn ended.
	TurnEndTimeout = 10 * time.Second
)

const commandHookType = "command"

type commandHook struct {
	Type        string `json:"type"`
	Command     string `json:"command"`
	AsyncRewake bool   `json:"asyncRewake,omitempty"`
	Timeout     int    `json:"timeout,omitempty"`
}

// hookRow is a hook fusen installs on one of an agent's events. The matcher narrows which of those events run it;
// rows of one event share it.
type hookRow struct {
	event   string
	matcher string
	hook    commandHook
}

// hookGroup is a hooks.json entry: the hooks an event runs when it matches.
type hookGroup struct {
	Matcher string        `json:"matcher,omitempty"`
	Hooks   []commandHook `json:"hooks"`
}

var shellSafe = regexp.MustCompile(`^[A-Za-z0-9_@%+=:,./-]+$`)

// hookNames are every hook fusen has installed, so installing again replaces what older versions wrote.
var hookNames = []string{"listen", "resumed", "turn-ended", "session-ended", "pending-comments", "stop", "prompt", "ended", "interrupt"}

// hookCommand is the shell command that runs a hook. A hook takes its parent for the agent, so exec has the shell the
// agent starts it with make way: some shells, like Ubuntu's sh, otherwise stay as the parent.
func hookCommand(executable, event, agent string) string {
	return "exec " + shellQuote(executable) + " hook " + event + " --agent " + agent
}

func shellQuote(text string) string {
	if shellSafe.MatchString(text) {
		return text
	}
	return "'" + strings.ReplaceAll(text, "'", `'\''`) + "'"
}

func setFusenHooks(settings *object, rows []hookRow) (bool, error) {
	hooks, err := parseObject(settings.get("hooks"))
	if err != nil {
		return false, fmt.Errorf("hooks: %w", err)
	}
	byEvent := map[string]hookGroup{}
	var events []string
	for _, row := range rows {
		group, seen := byEvent[row.event]
		if !seen {
			events = append(events, row.event)
		}
		group.Matcher, group.Hooks = row.matcher, append(group.Hooks, row.hook)
		byEvent[row.event] = group
	}
	found := false
	for _, event := range events {
		groups, had, eventErr := withFusenHooks(hooks.get(event), byEvent[event])
		if eventErr != nil {
			return false, fmt.Errorf("hooks.%s: %w", event, eventErr)
		}
		found = found || had
		hooks.set(event, groups)
	}
	raw, err := json.Marshal(hooks)
	if err != nil {
		return false, fmt.Errorf("hooks: %w", err)
	}
	settings.set("hooks", raw)
	return found, nil
}

// withFusenHooks drops the event's fusen hooks, whatever version wrote them, and adds installing.
func withFusenHooks(raw json.RawMessage, installing hookGroup) (groups json.RawMessage, had bool, err error) {
	var old []object
	if len(raw) > 0 {
		err = json.Unmarshal(raw, &old)
		if err != nil {
			return nil, false, fmt.Errorf("read hook groups: %w", err)
		}
	}
	kept := make([]any, 0, len(old)+1)
	for i := range old {
		group := &old[i]
		others, dropped, groupErr := othersHooks(group.get("hooks"), installing.Hooks)
		if groupErr != nil {
			return nil, false, groupErr
		}
		had = had || dropped
		if len(others) > 0 {
			group.set("hooks", others)
			kept = append(kept, group)
		}
	}
	kept = append(kept, installing)
	groups, err = json.Marshal(kept)
	if err != nil {
		return nil, false, fmt.Errorf("write hook groups: %w", err)
	}
	return groups, had, nil
}

func othersHooks(raw json.RawMessage, installing []commandHook) (others json.RawMessage, dropped bool, err error) {
	var hooks []object
	if len(raw) > 0 {
		err = json.Unmarshal(raw, &hooks)
		if err != nil {
			return nil, false, fmt.Errorf("read hooks: %w", err)
		}
	}
	kept := slices.DeleteFunc(slices.Clone(hooks), func(other object) bool { return isFusenHook(other, installing) })
	if len(kept) == 0 {
		return nil, len(hooks) > 0, nil
	}
	others, err = json.Marshal(kept)
	if err != nil {
		return nil, false, fmt.Errorf("write hooks: %w", err)
	}
	return others, len(kept) < len(hooks), nil
}

func isFusenHook(other object, installing []commandHook) bool {
	var command string
	err := json.Unmarshal(other.get("command"), &command)
	if err != nil {
		return false
	}
	return slices.ContainsFunc(installing, func(hook commandHook) bool { return hook.Command == command }) ||
		runsFusenHook(command)
}

// runsFusenHook reports whether command runs one of fusen's hooks, from any install path and any version: the program
// is fusen (or the fusen.js older versions ran with node), its arguments are hook and a hook's name, then at most
// --agent and the agent. A command that only mentions fusen, like `echo fusen hook stop`, is someone else's.
func runsFusenHook(command string) bool {
	words, ok := shellWords(command)
	if !ok {
		return false
	}
	for _, starter := range []string{"exec", "node"} {
		if len(words) > 0 && words[0] == starter {
			words = words[1:]
		}
	}
	if len(words) < 3 {
		return false
	}
	program, args := path.Base(words[0]), words[1:]
	if program != "fusen" && program != "fusen.js" || args[0] != "hook" || !slices.Contains(hookNames, args[1]) {
		return false
	}
	rest := args[2:]
	return len(rest) == 0 || len(rest) == 2 && rest[0] == "--agent"
}
