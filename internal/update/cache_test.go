package update_test

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/souvikinator/fusen/internal/update"
)

var noon = time.Date(2026, 12, 11, 12, 0, 0, 0, time.UTC)

func latestServer(t *testing.T, version string) (update.Source, *atomic.Int32) {
	t.Helper()
	var asked atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		asked.Add(1)
		writeJSON(t, w, map[string]any{"tag_name": version})
	}))
	t.Cleanup(server.Close)
	return sourceFor(server), &asked
}

func writeCache(t *testing.T, content string) string {
	t.Helper()
	file := filepath.Join(t.TempDir(), "update.json")
	err := os.WriteFile(file, []byte(content), 0o600)
	if err != nil {
		t.Fatal(err)
	}
	return file
}

func TestCacheWithoutAFileAsksAndSaves(t *testing.T) {
	t.Parallel()
	source, asked := latestServer(t, "v1.3.0")
	cache := update.Cache{File: filepath.Join(t.TempDir(), "update.json")}

	got, err := cache.Latest(t.Context(), source, noon)
	if err != nil || got != "v1.3.0" {
		t.Fatalf("Latest = %q, %v", got, err)
	}
	saved, err := os.ReadFile(cache.File)
	if err != nil {
		t.Fatal(err)
	}
	want := `{"checkedAt":"2026-12-11T12:00:00Z","latest":"v1.3.0"}`
	if string(saved) != want {
		t.Errorf("file = %s, want %s", saved, want)
	}
	if asked.Load() != 1 {
		t.Errorf("asked %d times, want 1", asked.Load())
	}
}

func TestCacheFreshAnswerIsNotAskedAgain(t *testing.T) {
	t.Parallel()
	source, asked := latestServer(t, "v9.9.9")
	cache := update.Cache{File: writeCache(t, `{"checkedAt":"2026-12-11T05:00:00Z","latest":"v1.3.0"}`)}

	got, err := cache.Latest(t.Context(), source, noon)
	if err != nil || got != "v1.3.0" {
		t.Fatalf("Latest = %q, %v", got, err)
	}
	if asked.Load() != 0 {
		t.Errorf("asked %d times, want 0", asked.Load())
	}
}

func TestCacheStaleOrUnusableFilesAreReplaced(t *testing.T) {
	t.Parallel()
	tests := map[string]string{
		"8 hours old":       `{"checkedAt":"2026-12-11T04:00:00Z","latest":"v1.3.0"}`,
		"older":             `{"checkedAt":"2026-01-01T00:00:00Z","latest":"v1.3.0"}`,
		"from the future":   `{"checkedAt":"2027-01-01T00:00:00Z","latest":"v1.3.0"}`,
		"not json":          `not json`,
		"empty":             ``,
		"wrong time":        `{"checkedAt":"yesterday","latest":"v1.3.0"}`,
		"no version":        `{"checkedAt":"2026-12-11T11:00:00Z"}`,
		"version not valid": `{"checkedAt":"2026-12-11T11:00:00Z","latest":"nightly"}`,
	}
	for name, content := range tests {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			source, asked := latestServer(t, "v2.0.0")
			cache := update.Cache{File: writeCache(t, content)}

			got, err := cache.Latest(t.Context(), source, noon)
			if err != nil || got != "v2.0.0" {
				t.Fatalf("Latest = %q, %v", got, err)
			}
			if asked.Load() != 1 {
				t.Errorf("asked %d times, want 1", asked.Load())
			}
			again, err := cache.Latest(t.Context(), source, noon.Add(time.Hour))
			if err != nil || again != "v2.0.0" || asked.Load() != 1 {
				t.Errorf("after saving: %q, %v, asked %d times", again, err, asked.Load())
			}
		})
	}
}

func TestCacheFailedCheckIsAnErrorAndKeepsTheOldFile(t *testing.T) {
	t.Parallel()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusBadGateway)
	}))
	t.Cleanup(server.Close)
	old := `{"checkedAt":"2026-12-01T00:00:00Z","latest":"v1.0.0"}`
	cache := update.Cache{File: writeCache(t, old)}

	_, err := cache.Latest(t.Context(), sourceFor(server), noon)
	if err == nil {
		t.Fatal("a failed check was not reported")
	}
	saved, err := os.ReadFile(cache.File)
	if err != nil || string(saved) != old {
		t.Errorf("file = %s (%v), want it untouched", saved, err)
	}
}

func TestCacheUnreadableFileIsAnError(t *testing.T) {
	t.Parallel()
	source, _ := latestServer(t, "v1.3.0")
	cache := update.Cache{File: t.TempDir()}

	_, err := cache.Latest(t.Context(), source, noon)
	if err == nil {
		t.Fatal("reading a folder as the cache worked")
	}
}
