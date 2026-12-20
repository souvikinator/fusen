package server

import (
	"net/http"
	"strings"
	"testing"

	"github.com/souvikinator/fusen/internal/store"
)

// handedOver asks the agent, hands the ask to a listener and confirms it, the way a plugin agent's listener does.
func handedOver(t *testing.T, h *harness, pageID string) store.Comment {
	t.Helper()
	var posted struct{ Comment store.Comment }
	h.do("POST", "/api/pages/"+pageID+"/comments", map[string]any{"body": "Is the chart right?", "ask": true}, &posted)
	var handed struct{ Handoff string }
	status := h.do("GET", "/api/wait?session=s1&agent=pi&timeout=30", nil, &handed)
	if status != http.StatusOK || handed.Handoff == "" {
		t.Fatalf("wait: %d %+v", status, handed)
	}
	status = h.do("POST", "/api/handoffs/"+handed.Handoff+"/confirm", struct{}{}, nil)
	if status != http.StatusOK {
		t.Fatalf("confirm: %d", status)
	}
	return posted.Comment
}

func TestATurnThatEndsWithoutAnAnswerLeavesTheAskUnansweredAndAskingAgainSendsItOnce(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	id := h.open("plan.html", "<p>x</p>")
	ask := handedOver(t, h, id)
	got := func() store.Comment {
		comment, ok := h.server.store.Comment(ask.ID)
		if !ok {
			t.Fatal("the ask is gone")
		}
		return comment
	}
	askAgain := "/api/pages/" + id + "/comments/" + ask.ID + "/ask-again"

	var refused struct{ Error string }
	status := h.do("POST", askAgain, struct{}{}, &refused)
	if status != http.StatusConflict || refused.Error == "" {
		t.Errorf("asking again before the turn ended: %d %q", status, refused.Error)
	}
	h.do("POST", "/api/turn-started?session=s1&agent=pi", struct{}{}, nil)
	h.do("POST", "/api/turn-ended?session=s1&agent=pi", struct{}{}, nil)
	if got().UnansweredAt == nil {
		t.Fatal("the turn ended and the ask has no mark")
	}

	var again struct{ Comment store.Comment }
	status = h.do("POST", askAgain, struct{}{}, &again)
	if status != http.StatusOK || again.Comment.ID != ask.ID || got().Status != store.CommentSent || got().UnansweredAt != nil {
		t.Errorf("asking again: %d %+v", status, got())
	}
	status = h.do("POST", askAgain, struct{}{}, nil)
	if status != http.StatusConflict {
		t.Errorf("asking again twice: %d", status)
	}
	other := h.open("other.html", "<p>y</p>")
	status = h.do("POST", "/api/pages/"+other+"/comments/"+ask.ID+"/ask-again", struct{}{}, nil)
	if status != http.StatusNotFound {
		t.Errorf("asking again through another page: %d", status)
	}
}

func TestAReplyAfterTheMarkTakesItOff(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	id := h.open("plan.html", "<p>x</p>")
	ask := handedOver(t, h, id)
	h.do("POST", "/api/turn-started?session=s1&agent=pi", struct{}{}, nil)
	h.do("POST", "/api/turn-ended?session=s1&agent=pi", struct{}{}, nil)

	status := h.do("POST", "/api/comments/"+ask.ID+"/reply?session=s1", map[string]string{"body": "Yes."}, nil)

	comment, _ := h.server.store.Comment(ask.ID)
	if status != http.StatusOK || comment.UnansweredAt != nil {
		t.Errorf("reply: %d, mark %v", status, comment.UnansweredAt)
	}
}

func TestAGuestIsToldNothingOfAnAskTheAgentLeftUnanswered(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	id := h.open("plan.html", "<p>x</p>")
	ask := handedOver(t, h.harness, id)
	h.do("POST", "/api/turn-started?session=s1&agent=pi", struct{}{}, nil)
	h.do("POST", "/api/turn-ended?session=s1&agent=pi", struct{}{}, nil)
	_, out := h.publish(id, targetWifi)
	visitor := newGuest(t, out.link())

	status, view := visitor.request("GET", "api", nil)

	if status != http.StatusOK || !strings.Contains(string(view), ask.ID) || strings.Contains(string(view), "unansweredAt") {
		t.Errorf("the guest's view: %d\n%s", status, view)
	}
	status, _ = visitor.request("POST", "api/comments/"+ask.ID+"/ask-again", struct{}{})
	if status == http.StatusOK {
		t.Errorf("a guest asked the agent again: %d", status)
	}
}
