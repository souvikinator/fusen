package server

import (
	"net/http"
	"slices"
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

func TestThePagesListCountsTheThreadsWithAQuestionThatWaitsForTheAgent(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	id := h.open("plan.html", "<p>x</p>")
	counts := func(when string, want int) {
		t.Helper()
		var overview struct {
			Pages []PageSummary `json:"pages"`
		}
		h.do("GET", "/api/overview", nil, &overview)
		i := slices.IndexFunc(overview.Pages, func(item PageSummary) bool { return item.ID == id })
		if i < 0 {
			t.Fatal("the page isn't listed")
		}
		got := overview.Pages[i].Waiting
		if got != want {
			t.Errorf("%s: %d waiting, want %d", when, got, want)
		}
	}
	h.do("POST", "/api/pages/"+id+"/comments", map[string]any{"body": "just a note"}, nil)
	counts("a plain comment", 0)
	ask := handedOver(t, h, id)
	counts("an ask the agent got", 0)
	h.do("POST", "/api/pages/"+id+"/comments", map[string]any{"body": "and this?", "ask": true, "parentId": ask.ID}, nil)
	counts("a follow-up ask in the same thread", 1)
	h.do("POST", "/api/pages/"+id+"/comments", map[string]any{"body": "another", "ask": true}, nil)
	counts("a second thread asked", 2)
	h.do("POST", "/api/pages/"+id+"/comments/"+ask.ID+"/resolve", struct{}{}, nil)
	counts("the first thread resolved", 1)
}

func TestThePagesListCountsTheThreadsThatSayNoAnswer(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	id := h.open("plan.html", "<p>x</p>")
	turnEnds := func() {
		h.do("POST", "/api/turn-started?session=s1&agent=pi", struct{}{}, nil)
		h.do("POST", "/api/turn-ended?session=s1&agent=pi", struct{}{}, nil)
	}
	counts := func(when string, want int) {
		t.Helper()
		var overview struct {
			Pages []PageSummary `json:"pages"`
		}
		h.do("GET", "/api/overview", nil, &overview)
		i := slices.IndexFunc(overview.Pages, func(item PageSummary) bool { return item.ID == id })
		if i < 0 {
			t.Fatal("the page isn't listed")
		}
		got := overview.Pages[i].Unanswered
		if got != want {
			t.Errorf("%s: %d No answer, want %d", when, got, want)
		}
	}
	ask := handedOver(t, h, id)
	counts("an ask the agent is on", 0)
	turnEnds()
	counts("a turn that ended without an answer", 1)
	h.do("POST", "/api/pages/"+id+"/comments/"+ask.ID+"/ask-again", struct{}{}, nil)
	counts("an ask sent again", 0)
	handedOver(t, h, id)
	turnEnds()
	counts("two asks left without an answer", 2)
	h.do("POST", "/api/pages/"+id+"/comments/"+ask.ID+"/resolve", struct{}{}, nil)
	counts("one of them resolved", 1)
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
