package server

import (
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/souvikinator/fusen/internal/store"
	"github.com/souvikinator/fusen/web"
)

const aFile = "1x2y3z"

// fileComment is a new comment whose thing lies in what the file of source says.
func fileComment(source string) map[string]any {
	return map[string]any{
		"body": "here", "place": map[string]any{"source": source, "memory": map[string]any{"from": 0}, "file": aFile},
	}
}

func (h *harness) postFilePlaced(pageID, source string) string {
	h.t.Helper()
	var out struct {
		Comment store.Comment `json:"comment"`
	}
	status := h.browser("POST", "/api/pages/"+pageID+"/comments", fileComment(source), &out)
	if status != http.StatusOK {
		h.t.Fatalf("post: %d", status)
	}
	return out.Comment.ID
}

func (h *harness) kept(pageID, folder string) []string {
	h.t.Helper()
	entries, err := os.ReadDir(filepath.Join(h.server.cfg.Home, "pages", pageID, folder))
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		h.t.Fatal(err)
	}
	names := make([]string, 0, len(entries))
	for _, entry := range entries {
		names = append(names, entry.Name())
	}
	return names
}

func TestAPlaceThatNamesItsFileKeepsTheFileAndNoReading(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	id := h.open("a.html", "<p>Total</p>")
	source := h.liveSource(id)

	comment := h.postFilePlaced(id, source)

	place := h.places(id)[comment]
	if place.Source != source || place.File != aFile || place.Reading != "" {
		t.Fatalf("place = %+v", place)
	}
	if len(h.kept(id, "readings")) != 0 || len(h.kept(id, "sources")) != 1 {
		t.Errorf("readings %v, sources %v", h.kept(id, "readings"), h.kept(id, "sources"))
	}
	h.write("a.html", "<p>Sum</p>")
	status, header, body := h.get("/api/pages/" + id + "/sources/" + source)
	if status != http.StatusOK || body != "<p>Total</p>" {
		t.Errorf("source: %d %q", status, body)
	}
	if header.Get("Content-Type") != "text/plain; charset=utf-8" || header.Get("X-Content-Type-Options") != "nosniff" {
		t.Errorf("the file could be run as a page: %v", header)
	}
	if header.Get("Cache-Control") != "private, max-age=31536000, immutable" {
		t.Errorf("cache: %v", header)
	}
}

func TestASourceIsGivenFromTheFileWhileItIsInThatState(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	id := h.open("a.html", "<p>Total</p>")
	source := h.liveSource(id)
	status, _, body := h.get("/api/pages/" + id + "/sources/" + source)
	if status != http.StatusOK || body != "<p>Total</p>" {
		t.Errorf("source: %d %q", status, body)
	}
	h.write("a.html", "<p>Sum</p>")
	status, _, _ = h.get("/api/pages/" + id + "/sources/" + source)
	if status != http.StatusNotFound {
		t.Errorf("a state that is gone: %d", status)
	}
}

func TestAPlaceNamingAnotherStateOfTheFileIsRefused(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	id := h.open("a.html", "<p>Total</p>")

	var refused refusal
	status := h.browser("POST", "/api/pages/"+id+"/comments", fileComment(strings.Repeat("0", 64)), &refused)

	if status != http.StatusConflict || refused.Code != codeSource {
		t.Errorf("%d %+v", status, refused)
	}
	if len(h.server.store.Threads(id)) != 0 || len(h.kept(id, "sources")) != 0 {
		t.Error("a refused comment was saved")
	}
}

func TestAPlaceHasAReadingOrNamesItsFile(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	id := h.open("a.html", "<p>Total</p>")
	source := h.liveSource(id)
	both := fileComment(source)
	both["reading"] = [][]any{}
	neither := map[string]any{"body": "here", "place": map[string]any{"source": source, "memory": map[string]any{}}}
	long := fileComment(source)
	long["place"] = map[string]any{"source": source, "memory": map[string]any{}, "file": strings.Repeat("a", web.Limits().PlaceKilobytes*1024+1)}
	for name, c := range map[string]struct {
		body map[string]any
		want int
	}{
		"both": {both, http.StatusBadRequest}, "neither": {neither, http.StatusBadRequest},
		"a file too long": {long, http.StatusRequestEntityTooLarge},
	} {
		status := h.browser("POST", "/api/pages/"+id+"/comments", c.body, nil)
		if status != c.want {
			t.Errorf("%s: %d, want %d", name, status, c.want)
		}
	}
	places := map[string]any{"source": source, "memories": map[string]any{}}
	status := h.browser("PUT", "/api/pages/"+id+"/places", places, nil)
	if status != http.StatusBadRequest {
		t.Errorf("places with neither: %d", status)
	}
}

func TestPlacesTakenAgainCanNameTheFile(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	id := h.open("a.html", "<p>Total</p>")
	comment := h.postFilePlaced(id, h.liveSource(id))
	h.write("a.html", "<h1>Plan</h1><p>Total</p>")
	now := h.liveSource(id)

	status := h.browser("PUT", "/api/pages/"+id+"/places", map[string]any{
		"source": now, "file": aFile, "memories": map[string]any{comment: map[string]any{"from": 1}},
	}, nil)

	place := h.places(id)[comment]
	if status != http.StatusOK || place.Source != now || place.File != aFile {
		t.Fatalf("%d %+v", status, place)
	}
	sources := h.kept(id, "sources")
	if len(sources) != 1 || sources[0] != now+".html" {
		t.Errorf("sources = %v, want only the new state", sources)
	}
}

// publishChecked publishes with the check of a state, as the tab that shows that state does.
func (h *sharingHarness) publishChecked(pageID, source, file string) published {
	h.t.Helper()
	request := map[string]any{
		"checksum": h.preview(pageID, targetWifi).Checksum, "to": []string{targetWifi},
		"fileCheck": map[string]any{"source": source, "file": file},
	}
	var out published
	status := h.browser("POST", "/api/pages/"+pageID+"/publish", request, &out)
	if status != http.StatusOK {
		h.t.Fatalf("publish: %d %s", status, out.Error)
	}
	return out
}

func TestACopyCarriesTheCheckOfTheStateItWasPackedFrom(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	id := h.open("plan.html", "<p>Total</p>")
	copied := h.liveSource(id)

	out := h.publishChecked(id, copied, aFile)

	view := newGuest(t, out.link()).view()
	if view.Version.Source != copied || view.Version.FileCheck != aFile {
		t.Errorf("a link is told %+v", view.Version)
	}
}

func TestACheckOfAnotherStateIsNotKept(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	id := h.open("plan.html", "<p>Total</p>")
	shown := h.liveSource(id)
	h.write("plan.html", "<p>Sum</p>")

	out := h.publishChecked(id, shown, aFile)

	latest, _ := h.server.store.LatestVersion(id)
	view := newGuest(t, out.link()).view()
	if latest.FileCheck != "" || view.Version.FileCheck != "" || view.Version.Source != h.liveSource(id) {
		t.Errorf("kept %q, a link is told %+v", latest.FileCheck, view.Version)
	}
}

func TestALinkIsGivenNoSourceAndItsPlaceKeepsTheCopyForTheOwner(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	id := h.open("plan.html", "<p>Total</p>")
	copied := h.liveSource(id)
	status, out := h.publish(id, targetWifi)
	if status != http.StatusOK {
		t.Fatalf("publish: %d", status)
	}
	h.write("plan.html", "<p>Sum</p>")
	visitor := newGuest(t, out.link())

	status, _ = visitor.request("GET", "api/sources/"+copied, nil)
	if status != http.StatusNotFound {
		t.Errorf("a link asked for a source: %d", status)
	}

	// The file has moved on, so what is kept for this guest's place is the copy.
	visitor.request("GET", "", nil)
	status, _ = visitor.request("POST", "api/comments", fileComment(copied))
	if status != http.StatusOK {
		t.Fatalf("guest comment: %d", status)
	}
	status, _, text := h.get("/api/pages/" + id + "/sources/" + copied)
	if status != http.StatusOK || text != "<p>Total</p>" {
		t.Errorf("kept: %d %q", status, text)
	}
}
