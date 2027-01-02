package server

import (
	"bytes"
	"encoding/json"
	"errors"
	"maps"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/souvikinator/fusen/internal/store"
	"github.com/souvikinator/fusen/internal/token"
)

// A linkView is what a link's view says about its threads and their places.
type linkView struct {
	Threads []guestThread          `json:"threads"`
	Places  map[string]store.Place `json:"places"`
}

func (g *guest) seen() linkView {
	g.t.Helper()
	status, data := g.request("GET", "api", nil)
	if status != http.StatusOK {
		g.t.Fatalf("guest view: %d %s", status, data)
	}
	var view linkView
	err := json.Unmarshal(data, &view)
	if err != nil {
		g.t.Fatal(err)
	}
	return view
}

func (v linkView) told() []string {
	told := make([]string, 0, len(v.Threads))
	for _, thread := range v.Threads {
		told = append(told, thread.ID)
	}
	return told
}

func (v linkView) placed() []string { return slices.Sorted(maps.Keys(v.Places)) }

// placedOn is a comment with its place on the given state of the page, in a reading of its own.
func placedOn(source, word string) map[string]any {
	return map[string]any{
		"body": word, "source": source, "place": map[string]any{"source": source, "memory": map[string]any{"from": 0}},
		"reading": [][]any{{word, false, true}},
	}
}

func (h *harness) ownerPosts(pageID string, fields map[string]any) string {
	h.t.Helper()
	var out struct {
		Comment store.Comment `json:"comment"`
	}
	status := h.browser("POST", "/api/pages/"+pageID+"/comments", fields, &out)
	if status != http.StatusOK {
		h.t.Fatalf("post: %d", status)
	}
	return out.Comment.ID
}

func (g *guest) posts(fields map[string]any) string {
	g.t.Helper()
	var out struct {
		Comment guestComment `json:"comment"`
	}
	status := g.post("api/comments", fields, &out)
	if status != http.StatusOK {
		g.t.Fatalf("guest post: %d", status)
	}
	return out.Comment.ID
}

// sharedPage is a page shared on the wifi, and someone who opened its link.
func sharedPage(t *testing.T) (h *sharingHarness, id string, ana *guest) {
	t.Helper()
	h = newSharingHarness(t)
	id = h.open("plan.html", "<p>Total</p>")
	status, out := h.publish(id, targetWifi)
	if status != http.StatusOK {
		t.Fatalf("publish: %d", status)
	}
	ana = newGuest(t, out.link())
	ana.request("GET", "", nil)
	return h, id, ana
}

func private(fields map[string]any) map[string]any {
	fields["ask"], fields["private"] = true, true
	return fields
}

func TestALinkIsNotToldOfAThreadStartedAheadOfItsCopy(t *testing.T) {
	t.Parallel()
	h, id, ana := sharedPage(t)
	copied := h.liveSource(id)
	public := h.ownerPosts(id, placedOn(copied, "public"))
	h.ownerPosts(id, private(placedOn(copied, "secret")))
	h.write("plan.html", "<p>Total</p><p>New</p>")
	early := h.ownerPosts(id, placedOn(h.liveSource(id), "early"))
	bare := h.ownerPosts(id, notPlaced(h.liveSource(id), "bare"))
	h.putPhoto(id, early, photoOn(h.liveSource(id), webpImage))
	photo := h.photoOf(id, early).ID
	// The file is put back as it was, and a tab takes the thread's place again: the copy's state now has one of it.
	h.write("plan.html", "<p>Total</p>")
	err := h.server.store.SetPlaces(id, &store.NewPlace{Source: copied, Reading: []byte(`[["early",false,true]]`)},
		map[string]json.RawMessage{early: json.RawMessage(`{"from":0}`)})
	if err != nil {
		t.Fatal(err)
	}
	reading := h.server.store.CopyPlaces(id)[early].Reading

	view := ana.seen()
	if !slices.Equal(view.told(), []string{public}) || !slices.Equal(view.placed(), []string{public}) {
		t.Errorf("told %v, places %v, want only %s", view.told(), view.placed(), public)
	}
	for _, path := range []string{"api/photos/" + photo, "api/readings/" + reading} {
		status, data := ana.request("GET", path, nil)
		if status != http.StatusNotFound {
			t.Errorf("%s: %d %s, want 404", path, status, data)
		}
	}
	status := ana.post("api/comments", map[string]any{"body": "guessed", "parentId": early}, nil)
	if status != http.StatusNotFound {
		t.Errorf("a reply to a held thread: %d, want 404", status)
	}
	status, data := ana.request("DELETE", "api/comments/"+early, nil)
	if status != http.StatusNotFound {
		t.Errorf("deleting a held thread: %d %s, want 404", status, data)
	}

	h.write("plan.html", "<p>Total</p><p>New</p>")
	status, _ = h.publish(id)
	view = ana.seen()
	if status != http.StatusOK || !slices.Equal(view.told(), []string{public, early, bare}) {
		t.Errorf("after publishing: %d, told %v", status, view.told())
	}
	status, data = ana.request("GET", "api/photos/"+photo, nil)
	if status != http.StatusOK {
		t.Errorf("its photo after publishing: %d %s", status, data)
	}
}

func TestAGuestsCommentOnAnOlderCopyIsRefused(t *testing.T) {
	t.Parallel()
	h, id, ana := sharedPage(t)
	kept := ana.posts(placedOn(h.liveSource(id), "here"))
	status, _ := ana.request("POST", "api/comments", placedOn("an older copy", "there"))

	if status != http.StatusConflict {
		t.Errorf("a comment placed on an older copy: %d, want 409", status)
	}
	places := h.places(id)
	view := ana.seen()
	if len(places) != 1 || places[kept].Source == "" || !slices.Equal(view.placed(), []string{kept}) {
		t.Errorf("places = %+v, the link's %v", places, view.placed())
	}
	if len(view.Threads) != 1 {
		t.Errorf("the link has %d threads, want the one that was kept", len(view.Threads))
	}
}

func (h *harness) otherPagesPhoto() string {
	h.t.Helper()
	other := h.open("other.html", "<p>Other</p>")
	comment := h.postPlaced(other, "one")
	h.putPhoto(other, comment, photoBody(append(webpImage, "other"...)))
	return h.photoOf(other, comment).ID
}

func TestALinkServesOnlyTheReadingsAndPhotosAGuestMaySee(t *testing.T) {
	t.Parallel()
	h, id, ana := sharedPage(t)
	copied := h.liveSource(id)
	public := h.ownerPosts(id, placedOn(copied, "public"))
	secret := h.ownerPosts(id, private(placedOn(copied, "secret")))
	h.write("plan.html", "<p>Total</p><p>New</p>")
	early := h.ownerPosts(id, placedOn(h.liveSource(id), "early"))
	photos := map[string]string{}
	for _, comment := range []string{public, secret} {
		h.putPhoto(id, comment, photoOn(copied, append(webpImage, comment...)))
		photos[comment] = h.photoOf(id, comment).ID
	}
	places := h.places(id)

	for name, c := range map[string]struct {
		path string
		want int
	}{
		"a seen thread's reading":          {"api/readings/" + places[public].Reading, http.StatusOK},
		"a private thread's reading":       {"api/readings/" + places[secret].Reading, http.StatusNotFound},
		"a reading only the live page has": {"api/readings/" + places[early].Reading, http.StatusNotFound},
		"a seen message's photo":           {"api/photos/" + photos[public], http.StatusOK},
		"a private thread's photo":         {"api/photos/" + photos[secret], http.StatusNotFound},
		"another page's photo":             {"api/photos/" + h.otherPagesPhoto(), http.StatusNotFound},
	} {
		status, data := ana.request("GET", c.path, nil)
		if status != c.want {
			t.Errorf("%s: %d %s, want %d", name, status, data, c.want)
		}
	}
}

func TestAChangeWaitsForTheCopyThatHasIt(t *testing.T) {
	t.Parallel()
	h, id, ana := sharedPage(t)
	root := h.ownerPosts(id, placedOn(h.liveSource(id), "public"))
	h.putPhoto(id, root, photoOn(h.liveSource(id), webpImage))
	first := h.photoOf(id, root).ID
	h.write("plan.html", "<p>Total: 12</p>")
	status, _ := h.postChange(id, root, changeBody(first, h.liveSource(id), jpegImage))
	if status != http.StatusOK {
		t.Fatalf("change: %d", status)
	}
	photo := h.changesOf(id, root)[0].Photo.ID
	given := func() []store.Change { return ana.seen().Threads[0].Changes }

	status, data := ana.request("GET", "api/photos/"+photo, nil)
	if len(given()) != 0 || status != http.StatusNotFound || !strings.Contains(string(data), store.ErrNoPhoto.Error()) {
		t.Errorf("before publishing: told %+v, the file %d %s", given(), status, data)
	}
	status, _ = h.publish(id)
	if status != http.StatusOK {
		t.Fatalf("publish: %d", status)
	}
	status, _ = ana.request("GET", "api/photos/"+photo, nil)
	if len(given()) != 1 || given()[0].Photo.ID != photo || status != http.StatusOK {
		t.Errorf("after publishing: told %+v, the file %d", given(), status)
	}
}

// Without a published copy there is no state of the page a link's photo could be of.
func TestALinkWithNoCopyTakesNoPhoto(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	id := h.open("plan.html", "<p>Total</p>")
	share, err := h.server.store.CreateShare(id, token.New(), store.Origin{Network: "127.0.0.0/8"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	const secret = "aaaaaaaaaaaaaaaaaaaaaaaa"
	data, err := json.Marshal(photoBody(webpImage))
	if err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequestWithContext(t.Context(), http.MethodPut, "http://127.0.0.1/", bytes.NewReader(data))
	r.AddCookie(&http.Cookie{Name: guestCookie, Value: secret + "." + h.server.signGuest(secret)})
	r.SetPathValue("token", share.Token)
	comment, err := h.server.store.AddComment(id, store.NewComment{Body: "mine", Author: store.AuthorGuest, GuestID: h.server.guestID(r)})
	if err != nil {
		t.Fatal(err)
	}
	r.SetPathValue("comment", comment.ID)

	_, err = h.server.guestPutPhoto(r)

	saved, _ := h.server.store.Comment(comment.ID)
	if !errors.Is(err, store.ErrNoVersion) || saved.Photo != nil {
		t.Errorf("%v, photo %+v", err, saved.Photo)
	}
}

// A link's tab is not trusted to say what it shows: its photo is of the copy the link has.
func TestAGuestsPhotoIsOfTheCopyTheLinkShows(t *testing.T) {
	t.Parallel()
	h, id, ana := sharedPage(t)
	source := h.liveSource(id)
	comment := ana.posts(placedOn(source, "mine"))
	h.write("plan.html", "<p>Total: 12</p>")
	body := photoBody(webpImage)
	body["source"] = "forged"

	status, data := ana.request("PUT", "api/comments/"+comment+"/photo", body)

	if status != http.StatusOK || h.photoOf(id, comment).Source != source {
		t.Errorf("%d %s: %+v, want the state %s", status, data, h.photoOf(id, comment), source)
	}
}

func TestAGuestAttachesThePhotoOfTheirOwnThreadOnce(t *testing.T) {
	t.Parallel()
	h, id, ana := sharedPage(t)
	bo := newGuest(t, ana.link)
	bo.request("GET", "", nil)
	mine := ana.posts(map[string]any{"body": "mine"})
	reply := ana.posts(map[string]any{"body": "and", "parentId": mine})
	theirs := bo.posts(map[string]any{"body": "theirs"})
	owners := h.ownerPosts(id, map[string]any{"body": "owner's"})

	put := func(comment string, body map[string]any) (int, string) {
		status, data := ana.request("PUT", "api/comments/"+comment+"/photo", body)
		var out refusal
		err := json.Unmarshal(data, &out)
		if err != nil {
			t.Fatal(err)
		}
		return status, out.Code
	}
	bad := photoBody([]byte("<svg/>"))
	for _, c := range []struct {
		name, comment string
		body          map[string]any
		want          int
		code          string
	}{
		{"someone else's", theirs, photoBody(webpImage), http.StatusNotFound, ""},
		{"the owner's", owners, photoBody(webpImage), http.StatusNotFound, ""},
		{"a reply", reply, photoBody(webpImage), http.StatusNotFound, ""},
		{"a bad photo", mine, bad, http.StatusBadRequest, ""},
		{"their own", mine, photoBody(webpImage), http.StatusOK, ""},
		{"a second time", mine, photoBody(webpImage), http.StatusConflict, codeTaken},
	} {
		status, code := put(c.comment, c.body)
		if status != c.want || code != c.code {
			t.Errorf("%s: %d %q, want %d %q", c.name, status, code, c.want, c.code)
		}
	}
	photo := h.photoOf(id, mine)
	seen := bo.seen()
	if photo == nil || len(seen.Threads) != 3 || seen.Threads[0].Photo == nil || seen.Threads[0].Photo.ID != photo.ID {
		t.Fatalf("photo = %+v, others see %+v", photo, seen.Threads)
	}
	status, data := bo.request("GET", "api/photos/"+photo.ID, nil)
	if status != http.StatusOK || !bytes.Equal(data, webpImage) {
		t.Errorf("the photo someone else gets: %d %q", status, data)
	}
}
