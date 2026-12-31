package cli

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"
)

const newReleaseLine = "fusen v1.1.0 is out: run `fusen update`"

// newReleaseWorld runs v1.0.0, whose fusen found v1.1.0 a day ago. Asking for releases fails the test.
func newReleaseWorld(t *testing.T) *world {
	t.Helper()
	releases := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		t.Errorf("a command asked for releases: %s", r.URL)
	}))
	t.Cleanup(releases.Close)
	w := newWorld(t)
	w.version = oldVersion
	w.vars["FUSEN_UPDATE_URL"] = releases.URL
	data, err := json.Marshal(map[string]any{"checkedAt": time.Now().Add(-24 * time.Hour), "latest": newVersion})
	if err != nil {
		t.Fatal(err)
	}
	err = os.WriteFile(w.cfg.UpdateFile(), data, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	return w
}

func TestEveryCommandSaysThatANewReleaseIsOut(t *testing.T) {
	t.Parallel()
	w := newReleaseWorld(t)
	for _, test := range []struct {
		args []string
		code int
	}{
		{[]string{"list"}, 0},
		{[]string{"shares"}, 0},
		{[]string{"version"}, 0},
		{[]string{"reply", "c_00000000", "Done"}, 1},
		{[]string{"open", "missing.html"}, 1},
	} {
		got := w.run("", test.args...)
		if got.code != test.code || strings.Count(got.errOut, newReleaseLine) != 1 {
			t.Errorf("fusen %v: %+v", test.args, got)
		}
		if strings.Contains(got.out, newReleaseLine) {
			t.Errorf("fusen %v says it among its results: %q", test.args, got.out)
		}
	}
}

func TestHooksNeverSayThatANewReleaseIsOut(t *testing.T) {
	t.Parallel()
	w := newReleaseWorld(t)
	for _, event := range []string{"turn-ended", "pending-comments"} {
		got := w.hook(event, "s1", "--agent", "claude")
		if got.code != 0 || got.out != "" || got.errOut != "" {
			t.Errorf("hook %s: %+v", event, got)
		}
	}
}

func TestCommandsWithTheirOwnWordOnUpdatesDoNotRepeatIt(t *testing.T) {
	t.Parallel()
	root := newRoot(t.Context(), &app{})
	for _, name := range []string{"doctor", "hook", "serve", "update"} {
		cmd, _, err := root.Find([]string{name})
		if err != nil || !isMarked(cmd, noUpdateLineKey) {
			t.Errorf("fusen %s: %v", name, err)
		}
	}
}

func TestNoCommandSaysAReleaseIsOutWithoutOne(t *testing.T) {
	t.Parallel()
	for _, test := range []struct {
		name  string
		spoil func(*world)
	}{
		{"it runs the latest", func(w *world) { w.version = newVersion }},
		{"a development build", func(w *world) { w.version = "dev" }},
		{"checks are off", func(w *world) { w.vars["FUSEN_NO_UPDATE_CHECK"] = "1" }},
		{"fusen never looked", func(w *world) { w.vars["FUSEN_HOME"] = w.t.TempDir() }},
	} {
		t.Run(test.name, func(t *testing.T) {
			t.Parallel()
			w := newReleaseWorld(t)
			test.spoil(w)
			got := w.run("", "version")
			if got.code != 0 || got.errOut != "" {
				t.Errorf("%+v", got)
			}
		})
	}
}

func TestACommandWorksWhenTheKnownReleaseCannotBeRead(t *testing.T) {
	t.Parallel()
	w := newReleaseWorld(t)
	err := os.Remove(w.cfg.UpdateFile())
	if err != nil {
		t.Fatal(err)
	}
	err = os.Mkdir(w.cfg.UpdateFile(), 0o700)
	if err != nil {
		t.Fatal(err)
	}
	got := w.run("", "version")
	if got.code != 0 || got.out != "fusen v1.0.0\n" || !strings.Contains(got.errOut, w.cfg.UpdateFile()) {
		t.Errorf("%+v", got)
	}
}
