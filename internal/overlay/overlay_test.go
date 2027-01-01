package overlay

import (
	"bytes"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"maps"
	"net/http"
	"net/http/httptest"
	"regexp"
	"slices"
	"strings"
	"testing"

	"golang.org/x/net/html"

	"github.com/souvikinator/fusen/internal/people"
	"github.com/souvikinator/fusen/web"
)

var importedModule = regexp.MustCompile(`(?m)^import [^;]*? from '\./([a-z-]+\.(?:js|json))'(?: with \{[^}]*\})?;`)

func TestProbeModulesAreWhatTheProbeImports(t *testing.T) {
	t.Parallel()
	needed := []string{"probe.js"}
	for i := 0; i < len(needed); i++ {
		if strings.HasSuffix(needed[i], ".json") {
			continue
		}
		source, err := fs.ReadFile(web.Overlay, "overlay/"+needed[i])
		if err != nil {
			t.Fatal(err)
		}
		for _, match := range importedModule.FindAllSubmatch(source, -1) {
			name := string(match[1])
			if !slices.Contains(needed, name) {
				needed = append(needed, name)
			}
		}
	}
	served := slices.Clone(probeModules)
	slices.Sort(needed)
	slices.Sort(served)
	if !slices.Equal(needed, served) {
		t.Errorf("the probe imports %v, the page's port serves %v", needed, served)
	}
}

func TestProbeOnlyServesTheProbesScriptsAndNothingElse(t *testing.T) {
	t.Parallel()
	status := func(opts ModuleOptions, file string) int {
		mux := http.NewServeMux()
		mux.Handle("GET /_fusen/{file}", Modules("overlay", opts))
		response := httptest.NewRecorder()
		mux.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/_fusen/"+file, http.NoBody))
		return response.Code
	}
	for file, want := range map[string]int{"probe.js": http.StatusOK, "app.js": http.StatusNotFound} {
		got := status(ModuleOptions{ProbeOnly: true}, file)
		if got != want {
			t.Errorf("the probe's port answers %d for %s, want %d", got, file, want)
		}
	}
	got := status(ModuleOptions{}, "app.js")
	if got != http.StatusOK {
		t.Errorf("the shell's port answers %d for app.js, want %d", got, http.StatusOK)
	}
}

func TestColorsAreServedToTheProbe(t *testing.T) {
	t.Parallel()
	mux := http.NewServeMux()
	mux.Handle("GET /_fusen/{file}", Modules("overlay", ModuleOptions{ProbeOnly: true}))
	response := httptest.NewRecorder()
	mux.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/_fusen/colors.js", http.NoBody))
	if response.Code != http.StatusOK || !strings.HasPrefix(response.Header().Get("Content-Type"), "text/javascript") {
		t.Errorf("colors.js: %d %q", response.Code, response.Header().Get("Content-Type"))
	}
}

func TestLimitsAreServedToTheShellOnly(t *testing.T) {
	t.Parallel()
	status := func(opts ModuleOptions) (int, string) {
		mux := http.NewServeMux()
		mux.Handle("GET /_fusen/{file}", Modules("overlay", opts))
		response := httptest.NewRecorder()
		mux.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/_fusen/limits.js", http.NoBody))
		return response.Code, response.Header().Get("Content-Type")
	}
	code, kind := status(ModuleOptions{})
	if code != http.StatusOK || !strings.HasPrefix(kind, "text/javascript") {
		t.Errorf("limits.js for the shell: %d %q", code, kind)
	}
	code, _ = status(ModuleOptions{ProbeOnly: true})
	if code != http.StatusNotFound {
		t.Errorf("the probe's port answers %d for limits.js, want %d", code, http.StatusNotFound)
	}
}

var hostileWords = []string{
	`"><img src=x onerror=alert(1)>`,
	`'><svg onload=alert(1)>`,
	`</title></script><script>alert(1)</script>`,
	`x" onload="alert(1)`,
	"`><iframe srcdoc='<script>alert(1)</script>'>",
	`javascript:alert(1)`,
}

type tag struct {
	name  string
	attrs map[string]string
}

func tagsOf(t *testing.T, page []byte) []tag {
	t.Helper()
	var tags []tag
	tokens := html.NewTokenizer(bytes.NewReader(page))
	for {
		kind := tokens.Next()
		if kind == html.ErrorToken {
			if !errors.Is(tokens.Err(), io.EOF) {
				t.Fatal(tokens.Err())
			}
			return tags
		}
		if kind != html.StartTagToken && kind != html.SelfClosingTagToken {
			continue
		}
		token := tokens.Token()
		found := tag{name: token.Data, attrs: map[string]string{}}
		for _, attr := range token.Attr {
			found.attrs[attr.Key] = attr.Val
		}
		tags = append(tags, found)
	}
}

func namesOf(tags []tag) []string {
	names := make([]string, 0, len(tags))
	for _, found := range tags {
		names = append(names, found.name)
	}
	return names
}

func tagNamed(t *testing.T, tags []tag, name string) tag {
	t.Helper()
	at := slices.IndexFunc(tags, func(found tag) bool { return found.name == name })
	if at < 0 {
		t.Fatalf("no <%s> in %v", name, namesOf(tags))
	}
	return tags[at]
}

func TestTheShellKeepsHostileWordsAsText(t *testing.T) {
	t.Parallel()
	for _, word := range hostileWords {
		shell := &Shell{
			PageID: word, API: word, Role: people.Role(word), Title: word, Frame: word,
			FrameOrigin: word, Sandbox: word, Site: word,
		}
		tags := tagsOf(t, ShellHTML(shell))
		want := []string{"html", "head", "meta", "meta", "title", "link", "style", "body", "iframe", "script"}
		if !slices.Equal(namesOf(tags), want) {
			t.Errorf("%q made the shell's tags %v, want %v", word, namesOf(tags), want)
			continue
		}
		frame := tagNamed(t, tags, "iframe")
		wantFrame := map[string]string{
			"id": "fusen-page", "title": word, "src": word, "sandbox": word, "allow": "clipboard-write; fullscreen",
		}
		if !maps.Equal(frame.attrs, wantFrame) {
			t.Errorf("%q made the frame %v", word, frame.attrs)
		}
		script := tagNamed(t, tags, "script")
		wantScript := map[string]string{
			"type": "module", "src": "/_fusen/app.js", "data-fusen-page": word, "data-fusen-api": word,
			"data-fusen-role": word, "data-fusen-frame-origin": word, "data-fusen-site": word,
		}
		if !maps.Equal(script.attrs, wantScript) {
			t.Errorf("%q made the script %v", word, script.attrs)
		}
	}
}

func TestTheHomePageKeepsAHostileWebsiteAsText(t *testing.T) {
	t.Parallel()
	for _, word := range hostileWords {
		tags := tagsOf(t, HomeHTML(word))
		want := []string{"html", "head", "meta", "meta", "meta", "title", "link", "style", "body", "script"}
		if !slices.Equal(namesOf(tags), want) {
			t.Errorf("%q made the home page's tags %v, want %v", word, namesOf(tags), want)
			continue
		}
		script := tagNamed(t, tags, "script")
		wantScript := map[string]string{
			"type": "module", "src": "/_fusen/home.js", "data-fusen-page": "", "data-fusen-role": "owner",
			"data-fusen-site": word,
		}
		if !maps.Equal(script.attrs, wantScript) {
			t.Errorf("%q made the script %v", word, script.attrs)
		}
	}
}

func TestTheProbeTagKeepsHostileWordsAsText(t *testing.T) {
	t.Parallel()
	for _, word := range hostileWords {
		page, err := InjectProbe([]byte("<body><p>x</p></body>"),
			Probe{PageID: word, ShellOrigins: []string{word, "http://ok"}, Written: word})
		if err != nil {
			t.Fatal(err)
		}
		tags := tagsOf(t, page)
		if !slices.Equal(namesOf(tags), []string{"body", "p", "script"}) {
			t.Errorf("%q made the page's tags %v", word, namesOf(tags))
			continue
		}
		script := tagNamed(t, tags, "script")
		wantScript := map[string]string{
			"type": "module", "src": "/_fusen/probe.js", "data-fusen-probe": word, "data-fusen-shell": word + " http://ok",
			"data-fusen-file": fmt.Sprintf("%x", sha256.Sum256([]byte("<body><p>x</p></body>"))), "data-fusen-written": word,
		}
		if !maps.Equal(script.attrs, wantScript) {
			t.Errorf("%q made the probe's script %v", word, script.attrs)
		}
	}
}
