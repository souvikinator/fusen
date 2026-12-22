package agents

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestClaudeHealthWarnsAboutAnAppEngineTooOld(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name    string
		engines []string
		ok      bool
		says    string
	}{
		{"no app", nil, false, ""},
		{"an app with no engine yet", []string{"staging"}, false, ""},
		{"old", []string{"2.1.330"}, false, "2.1.330, older than 2.1.335"},
		{"new enough", []string{"2.1.335"}, true, "2.1.335"},
		{"the newest counts, by number", []string{"2.1.99", "2.1.1000", "2.1.330"}, true, "2.1.1000"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()
			home := t.TempDir()
			for _, version := range c.engines {
				err := os.MkdirAll(filepath.Join(home, "Library", "Application Support", "Claude", "claude-code", version), 0o750)
				if err != nil {
					t.Fatal(err)
				}
			}

			got := claude.Health(context.Background(), &InstallContext{Home: home})

			if c.says == "" {
				if len(got) != 0 {
					t.Errorf("health = %+v, want none", got)
				}
				return
			}
			if len(got) != 1 || got[0].OK != c.ok || !strings.Contains(got[0].What, c.says) {
				t.Errorf("health = %+v", got)
			}
		})
	}
}
