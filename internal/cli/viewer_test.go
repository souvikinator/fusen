package cli

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestViewerSettingAndExport(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	got := w.run("", "viewer")
	if !strings.Contains(got.out, "gistpreview.github.io") {
		t.Fatalf("default viewer: %+v", got)
	}
	for _, bad := range []string{"http://me.github.io/v/", "https://me.github.io/v/?x=1", "me.github.io"} {
		refused := w.run("", "viewer", "set", bad)
		if refused.code != 1 {
			t.Errorf("accepted %q: %+v", bad, refused)
		}
	}
	got = w.run("", "viewer", "set", "https://me.github.io/v/")
	if got.code != 0 {
		t.Fatalf("set: %+v", got)
	}
	got = w.run("", "viewer")
	if !strings.Contains(got.out, "https://me.github.io/v/") {
		t.Fatalf("after set: %+v", got)
	}
	got = w.run("", "viewer", "reset")
	if !strings.Contains(got.out, "gistpreview.github.io") {
		t.Fatalf("reset: %+v", got)
	}

	got = w.run("", "viewer", "export", "site/viewer")
	if got.code != 0 {
		t.Fatalf("export: %+v", got)
	}
	for _, name := range []string{"index.html", "viewer.js", "README.md"} {
		_, err := os.Stat(filepath.Join(w.project, "site", "viewer", name))
		if err != nil {
			t.Errorf("export lacks %s", name)
		}
	}
}
