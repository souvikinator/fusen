package server

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/souvikinator/fusen/internal/store"
	"github.com/souvikinator/fusen/web"
)

var (
	webpImage = []byte("RIFF\x04\x00\x00\x00WEBPVP8 ")
	jpegImage = []byte("\xff\xd8\xff\xe0 jpeg")
)

func photoBody(image []byte) map[string]any {
	return map[string]any{
		"image": image, "width": 520, "height": 312, "says": "abc", "source": "one",
		"mark":  map[string]any{"x": 0, "y": 0.5, "width": 1, "height": 0},
		"lines": []any{map[string]any{"x": 0.1, "y": 0.2, "width": 0.3, "height": 0.1}},
		"isGap": true,
	}
}

// photoOn is a photo of this state of the page's source.
func photoOn(source string, image []byte) map[string]any {
	body := photoBody(image)
	body["source"] = source
	return body
}

// publishes saves a copy made of this state of the page's source.
func (h *harness) publishes(pageID, source string) {
	h.t.Helper()
	_, _, err := h.server.store.AddVersion(store.NewVersion{PageID: pageID, HTML: []byte(source), Checksum: source, Source: source})
	if err != nil {
		h.t.Fatal(err)
	}
}

func (h *harness) putPhoto(pageID, commentID string, body any) (status int, code string) {
	h.t.Helper()
	var out refusal
	status = h.browser("PUT", "/api/pages/"+pageID+"/comments/"+commentID+"/photo", body, &out)
	return status, out.Code
}

func (h *harness) photoOf(pageID, commentID string) *store.Photo {
	h.t.Helper()
	var view struct {
		Threads []store.Thread `json:"threads"`
	}
	h.browser("GET", "/api/pages/"+pageID, nil, &view)
	for _, thread := range view.Threads {
		for _, message := range thread.Messages() {
			if message.ID == commentID {
				return message.Photo
			}
		}
	}
	h.t.Fatalf("no comment %s", commentID)
	return nil
}

func TestAPhotoIsKeptOnACommentAndServed(t *testing.T) {
	t.Parallel()
	for kind, image := range map[string][]byte{"image/webp": webpImage, "image/jpeg": jpegImage} {
		h := newHarness(t)
		id := h.open("a.html", "<p>Total</p>")
		comment := h.postPlaced(id, "one")
		status, _ := h.putPhoto(id, comment, photoBody(image))
		if status != http.StatusOK {
			t.Fatalf("%s: put %d", kind, status)
		}
		photo := h.photoOf(id, comment)
		if photo == nil || photo.Width != 520 || !photo.IsGap || photo.Says != "abc" || len(photo.Lines) != 1 {
			t.Fatalf("%s: photo = %+v", kind, photo)
		}
		status, header, body := h.get("/api/pages/" + id + "/photos/" + photo.ID)
		if status != http.StatusOK || body != string(image) || header.Get("Content-Type") != kind ||
			header.Get("Cache-Control") != "private, max-age=31536000, immutable" || header.Get("X-Content-Type-Options") != "nosniff" {
			t.Errorf("%s: %d %q %v", kind, status, body, header)
		}
		status, code := h.putPhoto(id, comment, photoBody(image))
		if status != http.StatusConflict || code != "taken" {
			t.Errorf("a second photo: %d %q", status, code)
		}
		status, _, _ = h.get("/api/pages/" + id + "/photos/" + strings.Repeat("0", 64))
		if status != http.StatusNotFound {
			t.Errorf("a photo that isn't there: %d", status)
		}
	}
}

func TestAPhotoThatIsNotOneIsRefused(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	id := h.open("a.html", "<p>Total</p>")
	comment := h.postPlaced(id, "one")
	limits := web.Limits()
	outside := map[string]any{"x": 0, "y": 0, "width": 1.5, "height": 0}
	negative := map[string]any{"x": -0.1, "y": 0, "width": 0, "height": 0}
	for name, c := range map[string]struct {
		field string
		value any
		want  int
	}{
		"an svg":            {"image", []byte(`<svg xmlns="http://www.w3.org/2000/svg"/>`), http.StatusBadRequest},
		"a png":             {"image", []byte("\x89PNG\r\n\x1a\n"), http.StatusBadRequest},
		"no image":          {"image", []byte{}, http.StatusBadRequest},
		"too big":           {"image", append([]byte("\xff\xd8\xff"), make([]byte, limits.PhotoKilobytes*1024)...), http.StatusRequestEntityTooLarge},
		"no width":          {"width", 0, http.StatusBadRequest},
		"too tall":          {"height", limits.PhotoSide + 1, http.StatusBadRequest},
		"half a pixel":      {"width", 1.5, http.StatusBadRequest},
		"a mark past it":    {"mark", outside, http.StatusBadRequest},
		"a line before it":  {"lines", []any{negative}, http.StatusBadRequest},
		"too many lines":    {"lines", make([]store.Box, limits.PhotoLines+1), http.StatusBadRequest},
		"a long says":       {"says", strings.Repeat("a", limits.PhotoKeyRunes+1), http.StatusBadRequest},
		"a number for says": {"says", 1, http.StatusBadRequest},
	} {
		body := photoBody(webpImage)
		body[c.field] = c.value
		status, _ := h.putPhoto(id, comment, body)
		if status != c.want {
			t.Errorf("%s: %d, want %d", name, status, c.want)
		}
	}
	if h.photoOf(id, comment) != nil {
		t.Error("a refused photo was kept")
	}
}

func TestAPhotoHasNoPlaceOnAReply(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	id := h.open("a.html", "<p>Total</p>")
	root := h.postPlaced(id, "one")
	var reply struct {
		Comment store.Comment `json:"comment"`
	}
	h.browser("POST", "/api/pages/"+id+"/comments", map[string]any{"body": "me too", "parentId": root}, &reply)
	status, _ := h.putPhoto(id, reply.Comment.ID, photoBody(webpImage))
	if status != http.StatusBadRequest {
		t.Errorf("a photo on the owner's reply: %d", status)
	}
	status, _ = h.putPhoto(id, "c_gone", photoBody(webpImage))
	if status != http.StatusNotFound {
		t.Errorf("a photo on no comment: %d", status)
	}
}

func TestAPhotoGoesOutWithItsMessage(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	id := h.open("a.html", "<p>Total</p>")
	comment := h.postPlaced(id, "one")
	h.publishes(id, "one")
	h.putPhoto(id, comment, photoOn("one", webpImage))

	saved, ok := h.server.store.Comment(comment)
	if !ok || saved.Photo == nil {
		t.Fatalf("saved = %+v", saved)
	}
	for name, view := range map[string]any{
		"what goes to the Worker": h.server.workerLists(id, nil).Threads,
		"a guest's view":          h.server.guestThreads(id, "g"),
	} {
		data, err := json.Marshal(view)
		if err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(string(data), comment) || !strings.Contains(string(data), saved.Photo.ID) {
			t.Errorf("%s: %s", name, data)
		}
	}
}

func TestThePagesPortServesOnlyThePhotoLibraryOfTheVendors(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	for file, want := range map[string]int{"snapdom.js": http.StatusOK, "htm-preact.js": http.StatusNotFound} {
		response, err := h.content.Client().Get(h.content.URL + "/_fusen/vendor/" + file)
		if err != nil {
			t.Fatal(err)
		}
		err = response.Body.Close()
		if err != nil {
			t.Fatal(err)
		}
		if response.StatusCode != want {
			t.Errorf("%s: %d, want %d", file, response.StatusCode, want)
		}
	}
}

func TestAnAnswerNamesTheStateOfThePageItWasWrittenOn(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	id := h.open("a.html", "<p>Total</p>")
	root := h.postPlaced(id, "one")
	answer := func(body string) store.Comment {
		var said struct {
			Comment store.Comment `json:"comment"`
		}
		status := h.do("POST", "/api/comments/"+root+"/reply?session=s1", map[string]string{"body": body}, &said)
		if status != http.StatusOK {
			t.Fatalf("answer %q: %d", body, status)
		}
		return said.Comment
	}
	stateNow := func() string {
		page, _ := h.server.store.Page(id)
		_, source, err := readSource(page.File)
		if err != nil {
			t.Fatal(err)
		}
		return source
	}

	before := answer("nothing to change")
	if before.Source == "" || before.Source != stateNow() {
		t.Fatalf("an answer on the page as it was: source %q, the page's %q", before.Source, stateNow())
	}
	h.write("a.html", "<p>Total: 12</p>")
	after := answer("added the number")
	if after.Source != stateNow() || after.Source == before.Source {
		t.Errorf("an answer after an edit: source %q, before it %q, the page's %q", after.Source, before.Source, stateNow())
	}
	saved, _ := h.server.store.Comment(root)
	if saved.Source != "" {
		t.Errorf("the owner's comment names a state: %q", saved.Source)
	}
	data, err := json.Marshal(h.server.sharedThreads(id, true))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(data), after.ID) || strings.Contains(string(data), after.Source) {
		t.Errorf("what goes to the Worker names the state: %s", data)
	}
}
