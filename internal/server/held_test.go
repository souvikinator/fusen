package server

import (
	"encoding/json"
	"net/http"
	"slices"
	"strings"
	"testing"
)

// notPlaced is a comment of the author's with no place, on the given state of the page.
func notPlaced(source, body string) map[string]any {
	return map[string]any{"body": body, "source": source}
}

func TestAPublishOfAFilePutBackReleasesWhatWaits(t *testing.T) {
	t.Parallel()
	h, id, ana := sharedPage(t)
	h.write("plan.html", "<p>Total</p><p>New</p>")
	early := h.ownerPosts(id, notPlaced(h.liveSource(id), "early"))
	h.write("plan.html", "<p>Total</p>")
	before := ana.seen().told()

	status, _ := h.publish(id)
	view := ana.seen()

	if len(before) != 0 || status != http.StatusOK || !slices.Equal(view.told(), []string{early}) {
		t.Errorf("told %v before, %d, %v after", before, status, view.told())
	}
}

func TestTurningAnotherPlaceOnReleasesNothing(t *testing.T) {
	t.Parallel()
	h, id, ana := sharedPage(t)
	worker := newFakeWorker(t)
	worker.connect(h.server)
	h.write("plan.html", "<p>Total</p><p>New</p>")
	h.ownerPosts(id, notPlaced(h.liveSource(id), "early"))

	status, _ := h.publish(id, targetCloudflare)
	h.syncs()

	if status != http.StatusOK || len(ana.seen().told()) != 0 || len(worker.lastPushed(id)) != 0 {
		t.Errorf("%d: the wifi link is told %v, the Worker %v", status, ana.seen().told(), worker.lastPushed(id))
	}
}

// sent is all the fake Worker has been given of a page: its lists and its files.
func (f *fakeWorker) sent(pageID string) string {
	f.mu.Lock()
	defer f.mu.Unlock()
	data, err := json.Marshal([]any{f.pages[pageID].meta, f.pushed[pageID], f.places[pageID], f.asked, f.blobs})
	if err != nil {
		f.t.Fatal(err)
	}
	return string(data)
}

func TestAHeldThreadStaysOnTheLaptopUntilItIsPublished(t *testing.T) {
	t.Parallel()
	h, worker, id := onCloudflare(t)
	// A paired phone is told private threads, and still no held one.
	if h.browser("POST", "/api/pages/"+id+"/phone", nil, nil) != http.StatusOK {
		t.Fatal("no phone link")
	}
	h.write("plan.html", "<p>Total</p><p>New</p>")
	source := h.liveSource(id)
	placed := h.ownerPosts(id, placedOn(source, "placed words"))
	bare := h.ownerPosts(id, notPlaced(source, "bare words"))
	h.putPhoto(id, placed, photoOn(source, webpImage))
	photo := h.photoOf(id, placed).ID
	secrets := []string{placed, bare, "placed words", "bare words", photo, h.places(id)[placed].Reading}

	h.syncs()
	for _, secret := range secrets {
		if strings.Contains(worker.sent(id), secret) {
			t.Errorf("the Worker was given %q before the publish", secret)
		}
	}

	status, out := h.publish(id)
	h.syncs()
	pushed := worker.lastPushed(id)
	told := make([]string, 0, len(pushed))
	for _, thread := range pushed {
		told = append(told, thread.ID)
	}
	if status != http.StatusOK || len(out.Missed) != 0 || !slices.Equal(told, []string{placed, bare}) {
		t.Errorf("after publishing: %d %+v, the Worker's threads %v", status, out.Missed, told)
	}
	for _, secret := range secrets {
		if !strings.Contains(worker.sent(id), secret) {
			t.Errorf("the Worker lacks %q after the publish", secret)
		}
	}
}
