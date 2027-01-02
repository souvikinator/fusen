package server

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/souvikinator/fusen/internal/cloudflare"
	"github.com/souvikinator/fusen/internal/store"
)

// onCloudflare is a page published on a fake Worker.
func onCloudflare(t *testing.T) (h *sharingHarness, worker *fakeWorker, id string) {
	t.Helper()
	h = newSharingHarness(t)
	worker = newFakeWorker(t)
	worker.connect(h.server)
	id = h.open("plan.html", "<p>Total</p>")
	status, _ := h.publish(id, targetCloudflare)
	if status != http.StatusOK {
		t.Fatalf("publish: %d", status)
	}
	return h, worker, id
}

func (h *sharingHarness) syncs() {
	h.t.Helper()
	err := h.server.cloudSync.sync(context.Background(), true)
	if err != nil {
		h.t.Fatal(err)
	}
}

func TestAPublishSendsWhatItsListsNameBeforeThem(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	worker := newFakeWorker(t)
	worker.connect(h.server)
	id := h.open("plan.html", "<p>Total</p>")
	source := h.liveSource(id)
	placed := h.postPlaced(id, source)
	h.putPhoto(id, placed, photoOn(source, webpImage))
	h.postChange(id, placed, changeBody(h.photoOf(id, placed).ID, "a draft", jpegImage))
	h.ownerPosts(id, private(placedOn(source, "secret")))

	status, out := h.publish(id, targetCloudflare)

	if status != http.StatusOK || len(out.Missed) != 0 {
		t.Fatalf("publish: %d %+v", status, out)
	}
	worker.seen(func() {
		meta := worker.pages[id].meta
		places, _ := meta["places"].(map[string]any)
		if meta["source"] != source || len(places) != 1 || places[placed] == nil {
			t.Errorf("source %v, places %v", meta["source"], places)
		}
		if len(worker.blobs) != 1 {
			t.Errorf("the Worker has %d files, want the reading of the public thread", len(worker.blobs))
		}
	})
	h.syncs()
	worker.seen(func() {
		if len(worker.blobs) != 2 {
			t.Errorf("the Worker has %d files, want the reading and the photo of the published state", len(worker.blobs))
		}
	})
}

// The released Worker has nowhere to put a photo, and would take the lists and drop what they name.
func TestAPublishToAnOlderWorkerSaysToDeployItAgain(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	worker := newFakeWorker(t)
	worker.connect(h.server)
	id := h.open("plan.html", "<p>Total</p>")
	h.putPhoto(id, h.postPlaced(id, h.liveSource(id)), photoBody(webpImage))
	worker.seen(func() { worker.isOld = true })

	status, out := h.publish(id, targetCloudflare)

	if status != http.StatusBadGateway || !strings.Contains(out.Error, "fusen connect cloudflare") {
		t.Errorf("publish: %d %q", status, out.Error)
	}
	worker.seen(func() {
		if len(worker.pages) != 0 {
			t.Errorf("the page was sent: %v", worker.pages)
		}
	})
}

func TestASyncSendsWhatItsListsNameBeforeThem(t *testing.T) {
	t.Parallel()
	h, worker, id := onCloudflare(t)

	placed := h.postPlaced(id, h.liveSource(id))
	h.syncs()

	worker.seen(func() {
		place := worker.places[id][placed]
		if place.Source == "" || worker.blobs[id+"/readings/"+place.Reading] == nil || len(worker.pushed[id]) != 1 {
			t.Errorf("places %+v, threads %+v", worker.places[id], worker.pushed[id])
		}
	})
}

// The Worker reads no request over 32 MB, so many long pages sent in one would end all syncing.
func TestLongPagesAreSentInRequestsOfTheirOwn(t *testing.T) {
	t.Parallel()
	h, worker, first := onCloudflare(t)
	second := h.open("notes.html", "<p>Notes</p>")
	status, _ := h.publish(second, targetCloudflare)
	if status != http.StatusOK {
		t.Fatalf("publish: %d", status)
	}
	h.syncs()
	for _, id := range []string{first, second} {
		_, err := h.server.store.AddComment(id, store.NewComment{Body: strings.Repeat("a", 5<<20)})
		if err != nil {
			t.Fatal(err)
		}
	}
	sent := func() int { return len(worker.lastPushed(first)) + len(worker.lastPushed(second)) }

	h.syncs()
	if sent() != 1 || len(h.server.cloudSync.changes) != 1 {
		t.Fatalf("%d of 2 pages sent at once, %d syncs to follow", sent(), len(h.server.cloudSync.changes))
	}
	h.syncs()
	if sent() != 2 {
		t.Errorf("%d of 2 pages sent after the next", sent())
	}
}

func TestAPageTheWorkerLacksAFileOfIsSentAgain(t *testing.T) {
	t.Parallel()
	h, worker, id := onCloudflare(t)
	h.postPlaced(id, h.liveSource(id))
	worker.seen(func() { worker.lacking = id })

	err := h.server.cloudSync.sync(context.Background(), true)
	if err == nil {
		t.Fatal("the sync should fail, to be tried again")
	}
	if len(worker.lastPushed(id)) != 0 {
		t.Fatal("the Worker took the list")
	}
	h.syncs()
	if len(worker.lastPushed(id)) != 1 {
		t.Error("the page was not sent again")
	}
}

func TestAPublishWaitsForTheSyncThatIsSendingThePage(t *testing.T) {
	t.Parallel()
	h, worker, id := onCloudflare(t)
	h.ownerPosts(id, map[string]any{"body": "one"})
	h.write("plan.html", "<p>Total, edited</p>")
	published := make(chan struct{})
	worker.seen(func() {
		worker.midSync = func() {
			go func() {
				defer close(published)
				h.publish(id)
			}()
			// Long enough for a publish that doesn't wait to reach the Worker.
			time.Sleep(500 * time.Millisecond)
			if worker.page(id).meta["version"] != 1.0 {
				t.Error("a publish went out while a sync was sending the page")
			}
		}
	})

	h.syncs()
	<-published
}

// entryFor is a comment a guest made on the Worker.
func entryFor(pageID, commentID string) cloudflare.Entry {
	return cloudflare.Entry{
		ID: commentID, PageID: pageID, Author: "guest", GuestID: "aaaaaaaaaaaaaaaa", GuestName: "Ana", Body: "here",
		CreatedAt: time.Now(),
	}
}

func placeFor(source, reading string) *store.Place {
	return &store.Place{Source: source, Reading: reading, Memory: json.RawMessage(`{"from":0}`)}
}

func photoWith(id string) *store.Photo {
	return &store.Photo{ID: id, Width: 10, Height: 10, Says: "abc"}
}

// photoEntry is the photo that followed a guest's comment on the Worker.
func photoEntry(pageID, commentID string, photo *store.Photo) cloudflare.Entry {
	return cloudflare.Entry{
		ID: "x_" + photo.ID[:8], PageID: pageID, Kind: "photo", Target: commentID, GuestID: "aaaaaaaaaaaaaaaa", Photo: photo,
	}
}

func TestAGuestsPlaceAndPhotoComeDownWithTheirComment(t *testing.T) {
	t.Parallel()
	h, worker, id := onCloudflare(t)
	source := h.liveSource(id)
	reading := worker.keeps(id, cloudflare.BlobReadings, []byte(sentReading))
	entry := entryFor(id, "c_0000000a")
	entry.Place = placeFor(source, reading)
	photo := photoWith(worker.keeps(id, cloudflare.BlobPhotos, webpImage))
	worker.write(entry, photoEntry(id, entry.ID, photo))

	h.syncs()

	place := h.server.store.CopyPlaces(id)["c_0000000a"]
	if place.Source != source || place.Reading != reading {
		t.Errorf("place = %+v", place)
	}
	saved, _ := h.server.store.Comment("c_0000000a")
	if saved.Photo == nil || saved.Photo.ID != photo.ID || saved.Photo.Says != "abc" {
		t.Errorf("photo = %+v", saved.Photo)
	}
}

func TestAPhotoThatFollowedIsTakenForACommentFusenHas(t *testing.T) {
	t.Parallel()
	h, worker, id := onCloudflare(t)
	worker.write(entryFor(id, "c_0000000a"))
	h.syncs()

	photo := photoWith(worker.keeps(id, cloudflare.BlobPhotos, webpImage))
	worker.write(photoEntry(id, "c_0000000a", photo))
	h.syncs()

	saved, _ := h.server.store.Comment("c_0000000a")
	if saved.Photo == nil || saved.Photo.ID != photo.ID {
		t.Errorf("photo = %+v", saved.Photo)
	}
	// The Worker may say it again.
	worker.write(photoEntry(id, "c_0000000a", photo))
	h.syncs()
}

func TestAPhotoBringsBackNoCommentFusenDeleted(t *testing.T) {
	t.Parallel()
	h, worker, id := onCloudflare(t)
	worker.write(entryFor(id, "c_0000000a"))
	h.syncs()
	err := h.server.store.DeleteComment(id, "c_0000000a")
	if err != nil {
		t.Fatal(err)
	}

	worker.write(photoEntry(id, "c_0000000a", photoWith(worker.keeps(id, cloudflare.BlobPhotos, webpImage))))
	h.syncs()

	_, exists := h.server.store.Comment("c_0000000a")
	if exists {
		t.Error("the photo of a deleted comment brought it back")
	}
}

func TestACommentComesInWithoutWhatTheWorkerCannotGive(t *testing.T) {
	t.Parallel()
	h, worker, id := onCloudflare(t)
	gone := blobID([]byte("never sent"))
	entry := entryFor(id, "c_0000000a")
	entry.Place = placeFor(h.liveSource(id), gone)
	notAPhoto := photoWith(worker.keeps(id, cloudflare.BlobPhotos, []byte("\x89PNG")))
	worker.write(entry, entryFor(id, "c_0000000b"), photoEntry(id, entry.ID, photoWith(gone)), photoEntry(id, "c_0000000b", notAPhoto))

	h.syncs()

	for _, commentID := range []string{"c_0000000a", "c_0000000b"} {
		saved, ok := h.server.store.Comment(commentID)
		if !ok || saved.Photo != nil {
			t.Errorf("%s: saved %v, photo %+v", commentID, ok, saved.Photo)
		}
	}
	if len(h.server.store.CopyPlaces(id)) != 0 {
		t.Errorf("places = %+v", h.server.store.CopyPlaces(id))
	}
}

func TestAFailedRequestForAFileIsTriedAgain(t *testing.T) {
	t.Parallel()
	h, worker, id := onCloudflare(t)
	entry := entryFor(id, "c_0000000a")
	entry.Place = placeFor(h.liveSource(id), worker.keeps(id, cloudflare.BlobReadings, []byte(sentReading)))
	worker.write(entry)
	worker.seen(func() { worker.failBlobs = true })

	err := h.server.cloudSync.sync(context.Background(), true)
	if err == nil {
		t.Fatal("the sync should fail")
	}
	_, exists := h.server.store.Comment("c_0000000a")
	if exists {
		t.Fatal("the comment was taken without its place")
	}
	worker.seen(func() { worker.failBlobs = false })
	h.syncs()
	places := h.server.store.CopyPlaces(id)
	if places["c_0000000a"].Reading != entry.Place.Reading {
		t.Errorf("places = %+v", places)
	}
}

// A place that names its file has no reading to send to the Worker, or to fetch from it.
func TestAPlaceThatNamesItsFileNeedsNoFileOnTheWorker(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	worker := newFakeWorker(t)
	worker.connect(h.server)
	id := h.open("plan.html", "<p>Total</p>")
	source := h.liveSource(id)
	placed := h.postFilePlaced(id, source)

	status, out := h.publish(id, targetCloudflare)
	if status != http.StatusOK || len(out.Missed) != 0 {
		t.Fatalf("publish: %d %+v", status, out)
	}
	h.syncs()

	entry := entryFor(id, "c_0000000a")
	entry.Place = &store.Place{Source: source, File: aFile, Memory: json.RawMessage(`{"from":0}`)}
	worker.write(entry)
	h.syncs()

	// A sync after the guest's comment sends the lists that hold its place too.
	h.syncs()
	worker.seen(func() {
		if len(worker.blobs) != 0 || len(worker.places[id]) != 2 || worker.places[id]["c_0000000a"].File != aFile {
			t.Errorf("blobs %d, places %+v", len(worker.blobs), worker.places[id])
		}
	})
	copied := h.server.store.CopyPlaces(id)
	if copied["c_0000000a"].File != aFile || copied["c_0000000a"].Reading != "" || copied[placed].File != aFile {
		t.Errorf("places = %+v", copied)
	}
	if len(h.kept(id, "sources")) != 1 || len(h.kept(id, "readings")) != 0 {
		t.Errorf("sources %v, readings %v", h.kept(id, "sources"), h.kept(id, "readings"))
	}
}
