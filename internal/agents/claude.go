package agents

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"

	"github.com/souvikinator/fusen/internal/update"
)

// claudeInterrupt is the first Claude Code with the Interrupt hook. Without it, stopping a turn tells fusen nothing.
const claudeInterrupt = "2.1.335"

// claudeHealth warns when the Claude desktop app runs a Claude Code too old for fusen. The app's Code tab does not use
// the `claude` command: it downloads a copy of its own, one folder per version, so the newest folder is the one it runs.
// There is no such folder where the app isn't installed.
func claudeHealth(_ context.Context, in *InstallContext) []Health {
	engines := filepath.Join(in.Home, "Library", "Application Support", "Claude", "claude-code")
	versions, err := os.ReadDir(engines)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return []Health{{false, "couldn't see which Claude Code the Claude app runs: " + err.Error(), ""}}
	}
	newest := ""
	for _, version := range versions {
		name := version.Name()
		if update.IsRelease("v"+name) && (newest == "" || update.IsNewer("v"+name, "v"+newest)) {
			newest = name
		}
	}
	switch {
	case newest == "":
		return nil
	case update.IsNewer("v"+claudeInterrupt, "v"+newest):
		return []Health{{
			false, fmt.Sprintf("the Claude app runs Claude Code %s, older than %s: pressing Stop there leaves your comments waiting", newest, claudeInterrupt),
			"update the Claude app, then start a new session in it",
		}}
	default:
		return []Health{{true, "the Claude app runs Claude Code " + newest, ""}}
	}
}
