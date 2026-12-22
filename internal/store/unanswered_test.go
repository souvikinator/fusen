package store

import (
	"errors"
	"path/filepath"
	"testing"
)

// deliveredAsk is a page with one ask handed over and confirmed.
func deliveredAsk(t *testing.T) (s *Store, home string, page Page, ask Comment) {
	t.Helper()
	s, home = newStore(t)
	page = mustOpenPage(t, s, filepath.Join(home, "a.html"))
	ask = mustComment(t, s, page.ID, NewComment{Body: "Is the chart right?", Ask: true})
	mustDeliver(t, s, page.ID)
	return s, home, page, ask
}

func unansweredAt(t *testing.T, s *Store, id string) bool {
	t.Helper()
	got, ok := s.Comment(id)
	if !ok {
		t.Fatalf("no comment %s", id)
	}
	return got.UnansweredAt != nil
}

func TestOnlyADeliveredAskTheAgentHasNotRepliedToIsMarkedUnanswered(t *testing.T) {
	t.Parallel()
	s, _, page, ask := deliveredAsk(t)
	queued := mustComment(t, s, page.ID, NewComment{Body: "not handed over yet", Ask: true})
	note := mustComment(t, s, page.ID, NewComment{Body: "no ask"})

	err := s.MarkUnanswered([]string{ask.ID, queued.ID, note.ID, "c_missing"})
	if err != nil {
		t.Fatal(err)
	}
	if !unansweredAt(t, s, ask.ID) || unansweredAt(t, s, queued.ID) || unansweredAt(t, s, note.ID) {
		t.Error("only the delivered ask is marked")
	}

	answered := mustComment(t, s, page.ID, NewComment{Body: "answered ask", Ask: true})
	mustDeliver(t, s, page.ID)
	mustComment(t, s, page.ID, NewComment{Body: "Yes.", ParentID: answered.ID, Author: AuthorAgent})
	err = s.MarkUnanswered([]string{answered.ID})
	if err != nil || unansweredAt(t, s, answered.ID) {
		t.Errorf("an ask the agent replied to is marked: %v", err)
	}
}

func TestAnAgentReplyTakesTheMarkOffEveryAskOfTheThread(t *testing.T) {
	t.Parallel()
	s, _, page, ask := deliveredAsk(t)
	second := mustComment(t, s, page.ID, NewComment{Body: "and again?", ParentID: ask.ID, Ask: true})
	mustDeliver(t, s, page.ID)
	err := s.MarkUnanswered([]string{ask.ID, second.ID})
	if err != nil || !unansweredAt(t, s, ask.ID) || !unansweredAt(t, s, second.ID) {
		t.Fatalf("both asks are marked first: %v", err)
	}

	mustComment(t, s, page.ID, NewComment{Body: "Both: yes.", ParentID: ask.ID, Author: AuthorAgent})

	if unansweredAt(t, s, ask.ID) || unansweredAt(t, s, second.ID) {
		t.Error("a reply leaves a mark behind")
	}
}

func TestAMarkSurvivesARestart(t *testing.T) {
	t.Parallel()
	s, home, _, ask := deliveredAsk(t)
	err := s.MarkUnanswered([]string{ask.ID})
	if err != nil {
		t.Fatal(err)
	}

	reopened, err := Open(home, nil)
	if err != nil {
		t.Fatal(err)
	}

	if !unansweredAt(t, reopened, ask.ID) {
		t.Error("the mark was forgotten")
	}
}

func TestAskingAgainSendsTheSameAskOnceMore(t *testing.T) {
	t.Parallel()
	s, _, page, ask := deliveredAsk(t)
	_, err := s.AskAgain(page.ID, ask.ID)
	if !errors.Is(err, ErrNotUnanswered) {
		t.Fatalf("a delivered ask nobody marked: %v", err)
	}
	err = s.MarkUnanswered([]string{ask.ID})
	if err != nil {
		t.Fatal(err)
	}
	_, err = s.AskAgain("p_other", ask.ID)
	if !errors.Is(err, ErrNoComment) {
		t.Fatalf("asking again through another page: %v", err)
	}

	_, err = s.AskAgain(page.ID, ask.ID)
	if err != nil {
		t.Fatal(err)
	}
	got, _ := s.Comment(ask.ID)
	if got.Status != CommentSent || got.UnansweredAt != nil || got.DeliveredAt != nil || got.SentAt == nil || got.Body != ask.Body {
		t.Errorf("after asking again: %+v", got)
	}
	_, taken, err := s.TakePending([]string{page.ID})
	if err != nil || len(taken) != 1 || taken[0].ID != ask.ID {
		t.Errorf("the next listen did not get the ask: %+v %v", taken, err)
	}
	_, err = s.AskAgain(page.ID, ask.ID)
	if !errors.Is(err, ErrNotUnanswered) {
		t.Errorf("asking again twice: %v", err)
	}
}

func TestAnAskThatGoesUnansweredAgainAfterAskingAgainIsMarkedAgain(t *testing.T) {
	t.Parallel()
	s, _, page, ask := deliveredAsk(t)
	err := s.MarkUnanswered([]string{ask.ID})
	if err != nil {
		t.Fatal(err)
	}
	_, err = s.AskAgain(page.ID, ask.ID)
	if err != nil {
		t.Fatal(err)
	}
	mustDeliver(t, s, page.ID)

	err = s.MarkUnanswered([]string{ask.ID})

	if err != nil || !unansweredAt(t, s, ask.ID) {
		t.Errorf("the retry was not marked when it went unanswered too: %v", err)
	}
}

func TestAThreadIsAnsweredOnceTheAgentRepliesToItsNewestAsk(t *testing.T) {
	t.Parallel()
	s, _, page, ask := deliveredAsk(t)
	note := mustComment(t, s, page.ID, NewComment{Body: "no ask"})
	answered := func(id string) bool {
		t.Helper()
		for _, thread := range s.Threads(page.ID) {
			if thread.ID == id {
				return thread.Answered()
			}
		}
		t.Fatalf("no thread %s", id)
		return false
	}
	if answered(note.ID) || answered(ask.ID) {
		t.Fatal("a plain comment and an ask nobody answered count as answered")
	}

	mustComment(t, s, page.ID, NewComment{Body: "Yes.", ParentID: ask.ID, Author: AuthorAgent})
	mustComment(t, s, page.ID, NewComment{Body: "thanks", ParentID: ask.ID})
	if !answered(ask.ID) {
		t.Error("the agent replied, and a plain note after it changes nothing")
	}

	followUp := mustComment(t, s, page.ID, NewComment{Body: "and the p99?", ParentID: ask.ID, Ask: true})
	if answered(ask.ID) {
		t.Error("a follow-up ask waits for its own answer")
	}
	mustComment(t, s, page.ID, NewComment{Body: "Also fine.", ParentID: followUp.ID, Author: AuthorAgent})
	if !answered(ask.ID) {
		t.Error("the agent answered the follow-up")
	}
}
