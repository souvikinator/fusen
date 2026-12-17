package update_test

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/souvikinator/fusen/internal/update"
)

func TestNewSourceUsesTheGivenURLOrTheDefault(t *testing.T) {
	t.Parallel()
	custom := update.NewSource("http://localhost:9", "v1.0.0", "")
	if custom.URL != "http://localhost:9" || custom.Version != "v1.0.0" {
		t.Errorf("source = %+v, want the given URL", custom)
	}
	fallback := update.NewSource("", "v1.0.0", "")
	if fallback.URL != update.DefaultURL {
		t.Errorf("URL = %q, want %q", fallback.URL, update.DefaultURL)
	}
}

func TestLatestReadsTheReleaseAndSendsWhoAsks(t *testing.T) {
	t.Parallel()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/releases/latest" {
			t.Errorf("path = %q", r.URL.Path)
		}
		agent := r.Header.Get("User-Agent")
		if agent != "fusen/v1.0.0" {
			t.Errorf("User-Agent = %q", agent)
		}
		accept := r.Header.Get("Accept")
		if accept != "application/vnd.github+json" {
			t.Errorf("Accept = %q", accept)
		}
		writeJSON(t, w, map[string]any{
			"tag_name": "v1.2.3",
			"assets": []map[string]string{
				{"name": "checksums.txt", "browser_download_url": "http://example/checksums.txt"},
				{"name": "fusen_1.2.3_linux_amd64.tar.gz", "browser_download_url": "http://example/linux"},
			},
		})
	}))
	t.Cleanup(server.Close)

	release, err := sourceFor(server).Latest(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if release.Version != "v1.2.3" || len(release.Assets) != 2 ||
		release.Assets["fusen_1.2.3_linux_amd64.tar.gz"] != "http://example/linux" {
		t.Errorf("release = %+v", release)
	}
}

func TestLatestRefusesWhatItCannotTrust(t *testing.T) {
	t.Parallel()
	tests := map[string]struct {
		handler http.HandlerFunc
		want    error
	}{
		"server error": {
			handler: func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusInternalServerError) },
			want:    update.ErrBadResponse,
		},
		"no release yet": {
			handler: func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNotFound) },
			want:    update.ErrBadResponse,
		},
		"tag that is not a release": {
			handler: func(w http.ResponseWriter, _ *http.Request) {
				writeJSON(t, w, map[string]any{"tag_name": "nightly"})
			},
			want: update.ErrBadRelease,
		},
	}
	for name, test := range tests {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			server := httptest.NewServer(test.handler)
			t.Cleanup(server.Close)
			_, err := sourceFor(server).Latest(t.Context())
			if !errors.Is(err, test.want) {
				t.Errorf("err = %v, want %v", err, test.want)
			}
		})
	}
}

func TestLatestRefusesBrokenJSON(t *testing.T) {
	t.Parallel()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, err := w.Write([]byte("<html>"))
		if err != nil {
			t.Error(err)
		}
	}))
	t.Cleanup(server.Close)
	_, err := sourceFor(server).Latest(t.Context())
	if err == nil {
		t.Fatal("broken JSON was accepted")
	}
}

func sourceFor(server *httptest.Server) update.Source {
	return update.Source{URL: server.URL, Client: server.Client(), Version: "v1.0.0"}
}

func writeJSON(t *testing.T, w http.ResponseWriter, value any) {
	t.Helper()
	err := json.NewEncoder(w).Encode(value)
	if err != nil {
		t.Error(err)
	}
}
