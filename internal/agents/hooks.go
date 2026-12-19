package agents

import (
	"encoding/json"
	"fmt"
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

// hookRow is a hook fusen installs on one of an agent's events.
type hookRow struct {
	event string
	hook  commandHook
}

var (
	// Every name fusen has installed, so installing again replaces what older versions wrote.
	fusenHook = regexp.MustCompile(`fusen(\.js)?["']? hook (listen|turn-ended|pending-comments|stop|prompt|ended|interrupt)( --agent [\w-]+)?$`)
	shellSafe = regexp.MustCompile(`^[A-Za-z0-9_@%+=:,./-]+$`)
)

func hookCommand(executable, event, agent string) string {
	return shellQuote(executable) + " hook " + event + " --agent " + agent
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
	byEvent := map[string][]commandHook{}
	var events []string
	for _, row := range rows {
		_, seen := byEvent[row.event]
		if !seen {
			events = append(events, row.event)
		}
		byEvent[row.event] = append(byEvent[row.event], row.hook)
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
func withFusenHooks(raw json.RawMessage, installing []commandHook) (groups json.RawMessage, had bool, err error) {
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
		others, dropped, groupErr := othersHooks(group.get("hooks"), installing)
		if groupErr != nil {
			return nil, false, groupErr
		}
		had = had || dropped
		if len(others) > 0 {
			group.set("hooks", others)
			kept = append(kept, group)
		}
	}
	kept = append(kept, map[string][]commandHook{"hooks": installing})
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
	return slices.ContainsFunc(installing, func(hook commandHook) bool { return hook.Command == command }) || fusenHook.MatchString(command)
}
