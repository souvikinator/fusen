package store

import (
	"encoding/json"
	"errors"
	"os"
	"slices"
	"testing"
)

type deletionCase struct {
	Name    string `json:"name"`
	Viewer  string `json:"viewer"`
	GuestID string `json:"guestId"`
	Comment string `json:"comment"`
	Thread  Thread `json:"thread"`
	Expect  *struct {
		Remove      []string `json:"remove"`
		Withdraw    *string  `json:"withdraw"`
		WholeThread bool     `json:"wholeThread"`
	} `json:"expect"`
}

func (c *deletionCase) plan() (deletion, error) {
	if c.Viewer == "guest" {
		return c.Thread.guestDeletion(c.Comment, c.GuestID)
	}
	return c.Thread.ownerDeletion(c.Comment), nil
}

func TestDeletionRulesMatchTheSharedCases(t *testing.T) {
	t.Parallel()
	data, err := os.ReadFile("../../test/rules/deletions.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []deletionCase
	err = json.Unmarshal(data, &cases)
	if err != nil {
		t.Fatal(err)
	}
	if len(cases) == 0 {
		t.Fatal("no cases")
	}
	for i := range cases {
		c := &cases[i]
		plan, err := c.plan()
		if c.Expect == nil {
			if err == nil {
				t.Errorf("%s: allowed, want refused: %+v", c.Name, plan)
			}
			continue
		}
		if err != nil {
			t.Errorf("%s: refused: %v", c.Name, err)
			continue
		}
		withdraw := ""
		if c.Expect.Withdraw != nil {
			withdraw = *c.Expect.Withdraw
		}
		slices.Sort(plan.remove)
		want := slices.Sorted(slices.Values(c.Expect.Remove))
		if !slices.Equal(plan.remove, want) || plan.withdraw != withdraw || plan.wholeThread != c.Expect.WholeThread {
			t.Errorf("%s: got %+v, want %+v", c.Name, plan, c.Expect)
		}
	}
}

func TestDeletingAsTheOwnerRemovesMessagesAndAnAskThatWasQueuedIsSimplyGone(t *testing.T) {
	t.Parallel()
	s, dir := newStore(t)
	page := mustOpenPage(t, s, dir+"/a.html")
	root := mustComment(t, s, page.ID, NewComment{Body: "root", Author: AuthorGuest, GuestID: "g1"})
	ask := mustComment(t, s, page.ID, NewComment{Body: "ask", ParentID: root.ID, Ask: true})
	answer := mustComment(t, s, page.ID, NewComment{Body: "answer", ParentID: ask.ID, Author: AuthorAgent})
	other := mustComment(t, s, page.ID, NewComment{Body: "other", ParentID: root.ID})

	err := s.DeleteComment(page.ID, answer.ID)
	if err != nil {
		t.Fatal(err)
	}
	thread, _ := s.Thread(root.ID)
	if len(thread.Replies) != 1 || thread.Replies[0].ID != other.ID {
		t.Fatalf("an answer takes its question: %+v", thread.Replies)
	}
	err = s.DeleteComment(page.ID, root.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(s.Threads(page.ID)) != 0 {
		t.Fatal("the first message takes the thread, replies and all")
	}
	err = s.DeleteComment(page.ID, root.ID)
	if !errors.Is(err, ErrNoComment) {
		t.Fatalf("deleting twice: %v", err)
	}
}

func TestAGuestDeletesOnlyTheirOwnAndWhatOthersNeedStaysAsAPlaceholder(t *testing.T) {
	t.Parallel()
	s, dir := newStore(t)
	page := mustOpenPage(t, s, dir+"/a.html")
	root := mustComment(t, s, page.ID, NewComment{Body: "mine", Author: AuthorGuest, GuestID: "g1", GuestName: "Ana", Anchor: Anchor(`{"quote":"x"}`)})
	theirs := mustComment(t, s, page.ID, NewComment{Body: "theirs", ParentID: root.ID, Author: AuthorGuest, GuestID: "g2"})

	for _, who := range []string{"g1", "", "g3"} {
		err := s.DeleteCommentBy(page.ID, who, theirs.ID)
		if !errors.Is(err, ErrNotYours) {
			t.Fatalf("%q deleted a message that is not theirs: %v", who, err)
		}
	}
	err := s.DeleteCommentBy(page.ID, "g1", root.ID)
	if err != nil {
		t.Fatal(err)
	}
	got, _ := s.Comment(root.ID)
	if got.Body != "" || !got.Withdrawn || got.GuestName != "Ana" || got.GuestID != "g1" || string(got.Anchor) != `{"quote":"x"}` {
		t.Fatalf("a placeholder keeps who and where, and nothing said: %+v", got)
	}
	err = s.DeleteCommentBy(page.ID, "g1", root.ID)
	if !errors.Is(err, ErrWithdrawn) {
		t.Fatalf("deleting a placeholder again: %v", err)
	}

	reply := mustComment(t, s, page.ID, NewComment{Body: "reply to a placeholder", ParentID: root.ID, Author: AuthorGuest, GuestID: "g3"})
	if reply.ParentID != Optional(root.ID) {
		t.Fatalf("replying to a withdrawn first message: %+v", reply)
	}
	err = s.DeleteCommentBy(page.ID, "g2", theirs.ID)
	if err != nil {
		t.Fatal(err)
	}
	err = s.DeleteCommentBy(page.ID, "g3", reply.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(s.Threads(page.ID)) != 0 {
		t.Fatalf("a withdrawn first message with nothing under it goes: %+v", s.Threads(page.ID))
	}
}

func TestADeletedFirstMessageLooksTheSameWhetherOrNotAPrivateReplyIsUnderIt(t *testing.T) {
	t.Parallel()
	s, dir := newStore(t)
	page := mustOpenPage(t, s, dir+"/a.html")
	alone := mustComment(t, s, page.ID, NewComment{Body: "alone", Author: AuthorGuest, GuestID: "g1"})
	hiding := mustComment(t, s, page.ID, NewComment{Body: "hiding", Author: AuthorGuest, GuestID: "g1"})
	mustComment(t, s, page.ID, NewComment{Body: "for the agent", ParentID: hiding.ID, Ask: true, Private: true})

	for _, id := range []string{alone.ID, hiding.ID} {
		err := s.DeleteCommentBy(page.ID, "g1", id)
		if err != nil {
			t.Fatalf("%s: %v", id, err)
		}
	}
	_, hasAlone := s.Comment(alone.ID)
	kept, hasHiding := s.Comment(hiding.ID)
	if hasAlone || !hasHiding || !kept.Withdrawn {
		t.Fatalf("alone gone: %v, the other kept as a placeholder: %v %+v", !hasAlone, hasHiding, kept)
	}
}
