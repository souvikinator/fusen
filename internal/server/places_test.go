package server

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/souvikinator/fusen/internal/store"
	"github.com/souvikinator/fusen/web"
)

const sentReading = `[["Total",false,true],["<img:chart>",true,false]]`

type placedView struct {
	Places map[string]store.Place `json:"places"`
}

func (h *harness) places(pageID string) map[string]store.Place {
	h.t.Helper()
	var view placedView
	status := h.browser("GET", "/api/pages/"+pageID, nil, &view)
	if status != http.StatusOK || view.Places == nil {
		h.t.Fatalf("page view: %d %+v", status, view)
	}
	return view.Places
}

func (h *harness) postPlaced(pageID, source string) string {
	h.t.Helper()
	var out struct {
		Comment store.Comment `json:"comment"`
	}
	status := h.browser("POST", "/api/pages/"+pageID+"/comments", map[string]any{
		"body": "here", "place": map[string]any{"source": source, "memory": map[string]any{"from": 0}},
		"reading": json.RawMessage(sentReading),
	}, &out)
	if status != http.StatusOK {
		h.t.Fatalf("post: %d", status)
	}
	return out.Comment.ID
}

func probeSource(t *testing.T, page string) string {
	t.Helper()
	_, after, ok := strings.Cut(page, `data-fusen-file="`)
	if !ok {
		t.Fatalf("no probe in:\n%s", page)
	}
	source, _, _ := strings.Cut(after, `"`)
	return source
}

func sameJSON(t *testing.T, one, other string) bool {
	t.Helper()
	var values [2]any
	for i, text := range []string{one, other} {
		err := json.Unmarshal([]byte(text), &values[i])
		if err != nil {
			t.Fatal(err)
		}
	}
	return reflect.DeepEqual(values[0], values[1])
}

func (h *harness) liveSource(pageID string) string {
	h.t.Helper()
	_, _, page := h.getContent(h.contentPath(pageID))
	return probeSource(h.t, page)
}

func TestAPostedPlaceIsShownWithAReadingThatCanBeRead(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	id := h.open("a.html", "<p>Total</p>")
	if len(h.places(id)) != 0 {
		t.Error("a page with no comments has places")
	}
	comment := h.postPlaced(id, "one")
	place := h.places(id)[comment]
	if place.Source != "one" || place.Reading == "" || string(place.Memory) != `{"from":0}` {
		t.Fatalf("place = %+v", place)
	}
	status, header, body := h.get("/api/pages/" + id + "/readings/" + place.Reading)
	if status != http.StatusOK || !sameJSON(t, body, sentReading) || header.Get("Cache-Control") != "private, max-age=31536000, immutable" {
		t.Errorf("reading: %d %q %v", status, body, header)
	}
	status, _, _ = h.get("/api/pages/" + id + "/readings/" + strings.Repeat("0", 64))
	if status != http.StatusNotFound {
		t.Errorf("a reading that isn't there: %d", status)
	}
}

func TestAPlaceAndItsReadingGoTogether(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	id := h.open("a.html", "<p>Total</p>")
	place := map[string]any{"source": "one", "memory": map[string]any{}}
	pieces := json.RawMessage(sentReading)
	long := json.RawMessage(`["` + string(bytes.Repeat([]byte("a"), web.Limits().ReadingKilobytes*1024)) + `"]`)
	for name, c := range map[string]struct {
		extra map[string]any
		want  int
	}{
		"place alone":      {map[string]any{"place": place}, http.StatusBadRequest},
		"reading alone":    {map[string]any{"reading": pieces}, http.StatusBadRequest},
		"no source":        {map[string]any{"place": map[string]any{"memory": map[string]any{}}, "reading": pieces}, http.StatusBadRequest},
		"memory is a list": {map[string]any{"place": map[string]any{"source": "one", "memory": []int{}}, "reading": pieces}, http.StatusBadRequest},
		"reading is text":  {map[string]any{"place": place, "reading": "Total"}, http.StatusBadRequest},
		"reading too long": {map[string]any{"place": place, "reading": long}, http.StatusRequestEntityTooLarge},
	} {
		c.extra["body"] = "here"
		status := h.browser("POST", "/api/pages/"+id+"/comments", c.extra, nil)
		if status != c.want {
			t.Errorf("%s: %d, want %d", name, status, c.want)
		}
	}
	if len(h.server.store.Threads(id)) != 0 {
		t.Error("a refused comment was saved")
	}
}

func TestPlacesAreTakenOnlyOnTheFilesCurrentSource(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	id := h.open("a.html", "<p>Total</p>")
	comment := h.postPlaced(id, "old")
	before := h.places(id)[comment]
	body := map[string]any{
		"source": "old", "reading": json.RawMessage(`[["Sum",false,true]]`),
		"memories": map[string]any{comment: map[string]any{"from": 1}},
	}
	var refused refusal
	status := h.browser("PUT", "/api/pages/"+id+"/places", body, &refused)
	if status != http.StatusConflict || refused.Code != codeStale || h.places(id)[comment].Reading != before.Reading {
		t.Fatalf("stale: %d %+v %+v", status, refused, h.places(id))
	}
	current := h.liveSource(id)
	body["source"] = current
	status = h.browser("PUT", "/api/pages/"+id+"/places", body, nil)
	after := h.places(id)[comment]
	if status != http.StatusOK || after.Source != current || after.Reading == before.Reading || string(after.Memory) != `{"from":1}` {
		t.Fatalf("current: %d %+v", status, after)
	}
	status, _, _ = h.get("/api/pages/" + id + "/readings/" + before.Reading)
	if status != http.StatusNotFound {
		t.Errorf("a reading nothing names is still served: %d", status)
	}
}

func TestAMemoryTooLongToKeepIsRefusedWhenTakenAgainToo(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	id := h.open("a.html", "<p>Total</p>")
	current := h.liveSource(id)
	comment := h.postPlaced(id, current)
	before := h.places(id)[comment]
	long := strings.Repeat("a", web.Limits().PlaceKilobytes*1024)
	body := map[string]any{
		"source": current, "reading": json.RawMessage(`[["Sum",false,true]]`),
		"memories": map[string]any{comment: map[string]any{"words": long}},
	}
	status := h.browser("PUT", "/api/pages/"+id+"/places", body, nil)
	if status != http.StatusRequestEntityTooLarge || h.places(id)[comment].Reading != before.Reading {
		t.Errorf("status = %d, place = %+v", status, h.places(id)[comment])
	}
}

func TestAPublishedCopyIsServedWithTheSourceItWasPackedFrom(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	h.write("chart.png", "PNG")
	h.write("data.js", "const x = 1")
	id := h.open("plan.html", `<body><h1>Plan</h1><img src="chart.png"><script src="data.js"></script></body>`)
	live := h.liveSource(id)
	comment := h.postPlaced(id, live)

	status, out := h.publish(id, targetWifi)
	copied := h.server.store.CopyPlaces(id)
	if status != http.StatusOK || out.Version.Source != live || copied[comment].Source != live {
		t.Fatalf("publish: %d %+v, copy %+v, live source %q", status, out.Version, copied, live)
	}
	visitor := newGuest(t, out.link())
	_, page := visitor.request("GET", "content", nil)
	got := probeSource(t, string(page))
	if got != live || live == out.Version.Checksum {
		t.Errorf("the copy says %q, the page said %q, its checksum is %q", got, live, out.Version.Checksum)
	}
}

func TestAVersionFromBeforeSourcesIsServedWithItsChecksum(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	id := h.open("plan.html", `<h1>Plan</h1><script src="data.js"></script>`)
	status, out := h.publish(id, targetWifi)
	if status != http.StatusOK {
		t.Fatalf("publish: %d", status)
	}
	cfg := h.server.cfg
	file := filepath.Join(store.PagesDir(cfg.Home), id, "page.json")
	raw, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	var saved map[string]any
	err = json.Unmarshal(raw, &saved)
	if err != nil {
		t.Fatal(err)
	}
	saved["format"] = 3
	versions, ok := saved["versions"].([]any)
	if !ok || len(versions) != 1 {
		t.Fatalf("saved page: %s", raw)
	}
	version, ok := versions[0].(map[string]any)
	if !ok {
		t.Fatalf("saved page: %s", raw)
	}
	delete(version, "source")
	old, err := json.Marshal(saved)
	if err != nil {
		t.Fatal(err)
	}
	err = os.WriteFile(file, old, 0o600)
	if err != nil {
		t.Fatal(err)
	}

	upgraded, err := New(Options{Config: cfg, Version: "test", Logger: quietLogger()})
	if err != nil {
		t.Fatal(err)
	}
	guests := httptest.NewServer(upgraded.guestHandler())
	t.Cleanup(guests.Close)
	link, err := url.Parse(out.link())
	if err != nil {
		t.Fatal(err)
	}
	_, page := newGuest(t, guests.URL+link.Path).request("GET", "content", nil)
	got := probeSource(t, string(page))
	if got != out.Version.Checksum {
		t.Errorf("the old copy says %q, its checksum is %q", got, out.Version.Checksum)
	}
}
