package server

import (
	"net/http"
	"strings"
	"testing"

	"github.com/souvikinator/fusen/internal/store"
)

// changeBody is a photo taken after the photo with the id after, of the given state of the page.
func changeBody(after, source string, image []byte) map[string]any {
	body := photoOn(source, image)
	body["after"], body["isGap"] = after, false
	return body
}

func (h *harness) postChange(pageID, commentID string, body any) (status int, code string) {
	h.t.Helper()
	var out refusal
	status = h.browser("POST", "/api/pages/"+pageID+"/comments/"+commentID+"/changes", body, &out)
	return status, out.Code
}

func (h *harness) changesOf(pageID, commentID string) []store.Change {
	h.t.Helper()
	comment, ok := h.server.store.Comment(commentID)
	if !ok || comment.PageID != pageID {
		h.t.Fatalf("no comment %s", commentID)
	}
	return comment.Changes
}

// photographed is a thread with its first photo, and the id of that photo.
func (h *harness) photographed(pageID string) (comment, photo string) {
	h.t.Helper()
	comment = h.postPlaced(pageID, "one")
	h.putPhoto(pageID, comment, photoBody(webpImage))
	return comment, h.photoOf(pageID, comment).ID
}

func TestAChangeIsTakenAfterTheLatestPhotoAlone(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	id := h.open("a.html", "<p>Total</p>")
	comment, first := h.photographed(id)

	status, _ := h.postChange(id, comment, changeBody(first, "two", jpegImage))
	changes := h.changesOf(id, comment)
	if status != http.StatusOK || len(changes) != 1 || changes[0].Photo.Says != "abc" {
		t.Fatalf("%d %+v", status, changes)
	}
	status, code := h.postChange(id, comment, changeBody(first, "two", webpImage))
	if status != http.StatusConflict || code != codeTaken || len(h.changesOf(id, comment)) != 1 {
		t.Errorf("after an earlier photo: %d %q", status, code)
	}
	latest := changes[0].Photo.ID
	long := changeBody(latest, "two", webpImage)
	long["says"] = strings.Repeat("a", 17)
	for name, body := range map[string]map[string]any{
		"no image kind":        changeBody(latest, "two", []byte("<svg/>")),
		"no photo named":       changeBody("", "two", webpImage),
		"no state of the page": changeBody(latest, "", webpImage),
		"a key too long":       long,
	} {
		status, _ = h.postChange(id, comment, body)
		if status != http.StatusBadRequest {
			t.Errorf("%s: %d", name, status)
		}
	}
	if len(h.changesOf(id, comment)) != 1 {
		t.Error("a refused change was kept")
	}
}

func TestAGuestAddsNoChange(t *testing.T) {
	t.Parallel()
	h, id, ana := sharedPage(t)
	comment := ana.posts(placedOn(h.liveSource(id), "mine"))
	ana.request("PUT", "api/comments/"+comment+"/photo", photoBody(webpImage))
	first := h.photoOf(id, comment).ID

	status := ana.post("api/comments/"+comment+"/changes", changeBody(first, h.liveSource(id), jpegImage), nil)
	if status != http.StatusNotFound || len(h.changesOf(id, comment)) != 0 {
		t.Errorf("%d %+v", status, h.changesOf(id, comment))
	}
}

// An answer to a private ask stays the owner's. The change it made is on the published page for all to see.
func TestALinkIsNotToldWhichPrivateAnswerMadeAChange(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	id := h.open("a.html", "<p>Total</p>")
	h.publishes(id, "one")
	root, first := h.photographed(id)
	h.ownerPosts(id, map[string]any{"body": "secretly", "parentId": root, "ask": true, "private": true})
	status, _ := h.postChange(id, root, changeBody(first, "two", jpegImage))
	if status != http.StatusOK {
		t.Fatalf("change: %d", status)
	}
	h.publishes(id, "two")
	answer, err := h.server.store.AddComment(id, store.NewComment{
		Body: "done", ParentID: root, Author: store.AuthorAgent, Private: true, Source: "two",
	})
	if err != nil {
		t.Fatal(err)
	}

	shared := h.server.sharedThreads(id, false)
	phone := h.server.sharedThreads(id, true)
	if len(shared) != 1 || len(shared[0].Changes) != 1 || shared[0].Changes[0].Answer != "" {
		t.Errorf("a link gets %+v", shared)
	}
	if phone[0].Changes[0].Answer != answer.ID || h.changesOf(id, root)[0].Answer != answer.ID {
		t.Errorf("the owner's phone gets %+v", phone[0].Changes)
	}
}

func TestTheOwnersPhotoSaysWhichStateOfThePageItIsOf(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	id := h.open("a.html", "<p>Total</p>")
	comment := h.postPlaced(id, "one")
	body := photoBody(webpImage)
	delete(body, "source")

	var out refusal
	status := h.browser("PUT", "/api/pages/"+id+"/comments/"+comment+"/photo", body, &out)
	if status != http.StatusBadRequest {
		t.Errorf("without its state: %d %q", status, out.Error)
	}
	h.putPhoto(id, comment, photoBody(webpImage))
	got := h.photoOf(id, comment).Source
	if got != "one" {
		t.Errorf("state = %q", got)
	}
}
