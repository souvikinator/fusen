package server

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
)

const stoodReading = `[["where it stood",false,true]]`

func (h *harness) stands(pageID, comment string) {
	h.t.Helper()
	status := h.browser("PUT", "/api/pages/"+pageID+"/places", map[string]any{
		"source": h.liveSource(pageID), "isStood": true, "reading": json.RawMessage(stoodReading),
		"memories": map[string]any{comment: map[string]any{"stood": map[string]any{}}},
	}, nil)
	if status != http.StatusOK {
		h.t.Fatalf("stood: %d", status)
	}
}

func TestALinkGetsWhereAThingStoodOnceItsStateIsPublished(t *testing.T) {
	t.Parallel()
	h, id, ana := sharedPage(t)
	copied := h.liveSource(id)
	comment := ana.posts(placedOn(copied, "gone"))
	before := ana.seen().Places[comment]
	h.write("plan.html", "<p>New</p>")
	h.stands(id, comment)
	stood := h.places(id)[comment].Stood
	if stood == nil || h.places(id)[comment].Source != copied || ana.seen().Places[comment].Source != copied {
		t.Fatalf("laptop %+v, link %+v", h.places(id), ana.seen().Places)
	}

	status, _ := h.publish(id)
	got := ana.seen().Places[comment]
	if status != http.StatusOK || got.Source != stood.Source || got.Reading != stood.Reading || got.Reading == before.Reading || got.Stood != nil {
		t.Fatalf("%d: the link has %+v, want %+v", status, got, stood)
	}
	status, data := ana.request("GET", "api/readings/"+got.Reading, nil)
	if status != http.StatusOK || !sameJSON(t, string(data), stoodReading) {
		t.Errorf("its reading: %d %s", status, data)
	}
}

func TestTheWorkerGetsWhereAThingStoodWithTheCopyOfItsState(t *testing.T) {
	t.Parallel()
	h, worker, id := onCloudflare(t)
	comment := h.ownerPosts(id, placedOn(h.liveSource(id), "gone"))
	h.syncs()
	h.write("plan.html", "<p>New</p>")
	h.stands(id, comment)
	stood := h.places(id)[comment].Stood
	h.syncs()
	if stood == nil || strings.Contains(worker.sent(id), stood.Reading) {
		t.Fatalf("stood %+v; the Worker was given the reading before the publish", stood)
	}

	status, out := h.publish(id)
	h.syncs()
	sent := worker.sent(id)
	if status != http.StatusOK || len(out.Missed) != 0 || !strings.Contains(sent, "readings/"+stood.Reading) {
		t.Errorf("%d %+v: the Worker was given %s", status, out.Missed, sent)
	}
}
