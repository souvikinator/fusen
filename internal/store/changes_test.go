package store

import (
	"errors"
	"slices"
	"testing"
)

func changeOf(after, image string) NewChange {
	return NewChange{NewPhoto: photoOf(image), After: after, Source: "two"}
}

func mustAddChange(t *testing.T, s *Store, pageID, commentID string, change NewChange) Change {
	t.Helper()
	err := s.AddChange(pageID, commentID, change)
	if err != nil {
		t.Fatal(err)
	}
	comment, _ := s.Comment(commentID)
	return comment.Changes[len(comment.Changes)-1]
}

func TestAChangeIsAddedOnlyAfterTheLatestPhoto(t *testing.T) {
	t.Parallel()
	s, home := newStore(t)
	page := mustOpenPage(t, s, "/x/a.html")
	root := mustComment(t, s, page.ID, NewComment{Body: "root"})
	first := mustSetPhoto(t, s, page.ID, root.ID, "one")

	change := mustAddChange(t, s, page.ID, root.ID, changeOf(first.ID, "two"))
	if change.Source != "two" || change.Answer != "" || change.AheadOf != 0 || change.CreatedAt.IsZero() {
		t.Errorf("change = %+v", change)
	}
	// Another tab, or a request that was late, took its photo after the one that is no longer the latest.
	err := s.AddChange(page.ID, root.ID, changeOf(first.ID, "three"))
	if !errors.Is(err, ErrPhotoTaken) {
		t.Errorf("after an earlier photo: %v", err)
	}
	mustAddChange(t, s, page.ID, root.ID, changeOf(change.Photo.ID, "three"))

	before := snapshot(t, s)
	reopened, err := Open(home, nil)
	if err != nil {
		t.Fatal(err)
	}
	after := snapshot(t, reopened)
	saved, _ := reopened.Comment(root.ID)
	if after != before || len(saved.Changes) != 2 {
		t.Errorf("after a restart the data is\n%s\nbut was\n%s", after, before)
	}
}

func TestAChangeNamesAnAnswerOfTheAgentsInItsThread(t *testing.T) {
	t.Parallel()
	s, _ := newStore(t)
	page := mustOpenPage(t, s, "/x/a.html")
	root := mustComment(t, s, page.ID, NewComment{Body: "root"})
	other := mustComment(t, s, page.ID, NewComment{Body: "other"})
	mine := mustComment(t, s, page.ID, NewComment{Body: "mine", ParentID: root.ID})
	foreign := mustComment(t, s, page.ID, NewComment{Body: "done", ParentID: other.ID, Author: AuthorAgent})
	answer := mustComment(t, s, page.ID, NewComment{Body: "done", ParentID: root.ID, Author: AuthorAgent})
	first := mustSetPhoto(t, s, page.ID, root.ID, "one")

	for name, id := range map[string]string{"the owner's reply": mine.ID, "another thread's answer": foreign.ID, "none": "c_gone"} {
		change := changeOf(first.ID, "two")
		change.Answer = id
		err := s.AddChange(page.ID, root.ID, change)
		if !errors.Is(err, ErrNoComment) {
			t.Errorf("%s: %v", name, err)
		}
	}
	named := changeOf(first.ID, "two")
	named.Answer = answer.ID
	change := mustAddChange(t, s, page.ID, root.ID, named)
	again := changeOf(change.Photo.ID, "three")
	again.Answer = answer.ID
	err := s.AddChange(page.ID, root.ID, again)
	if change.Answer != answer.ID || !errors.Is(err, ErrPhotoTaken) {
		t.Errorf("change = %+v, a second change of the same answer: %v", change, err)
	}
}

func TestOnlyAThreadWithAFirstPhotoHasChanges(t *testing.T) {
	t.Parallel()
	s, _ := newStore(t)
	page := mustOpenPage(t, s, "/x/a.html")
	elsewhere := mustOpenPage(t, s, "/x/b.html")
	bare := mustComment(t, s, page.ID, NewComment{Body: "bare"})
	root := mustComment(t, s, page.ID, NewComment{Body: "root"})
	reply := mustComment(t, s, page.ID, NewComment{Body: "reply", ParentID: root.ID})
	first := mustSetPhoto(t, s, page.ID, root.ID, "one")

	for name, c := range map[string]struct {
		pageID, commentID string
		want              error
	}{
		"no first photo":  {page.ID, bare.ID, ErrNoPhotoHere},
		"a reply":         {page.ID, reply.ID, ErrNoPhotoHere},
		"another page":    {elsewhere.ID, root.ID, ErrNoComment},
		"no such comment": {page.ID, "c_gone", ErrNoComment},
	} {
		err := s.AddChange(c.pageID, c.commentID, changeOf(first.ID, "two"))
		if !errors.Is(err, c.want) {
			t.Errorf("%s: %v, want %v", name, err, c.want)
		}
	}
}

func TestAChangeOnAStateTheCopyDoesNotHaveIsAheadOfIt(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		published string
		ahead     int
	}{
		"nothing published":              {},
		"the copy's state":               {published: "two"},
		"a state the copy does not have": {published: "one", ahead: 1},
	} {
		s, _ := newStore(t)
		page := mustOpenPage(t, s, "/x/a.html")
		root := mustComment(t, s, page.ID, NewComment{Body: "root"})
		first := mustSetPhoto(t, s, page.ID, root.ID, "one")
		if c.published != "" {
			mustAddVersion(t, s, page.ID, c.published)
		}
		change := mustAddChange(t, s, page.ID, root.ID, changeOf(first.ID, "two"))
		if change.AheadOf != c.ahead {
			t.Errorf("%s: ahead of %d, want %d", name, change.AheadOf, c.ahead)
		}
	}
}

// answerOn is an answer of the agent's, written on this state of the page.
func answerOn(t *testing.T, s *Store, pageID, rootID, source string) Comment {
	t.Helper()
	return mustComment(t, s, pageID, NewComment{Body: "done", ParentID: rootID, Author: AuthorAgent, Source: source})
}

func namesOf(t *testing.T, s *Store, commentID string) []string {
	t.Helper()
	comment, _ := s.Comment(commentID)
	names := make([]string, 0, len(comment.Changes))
	for _, change := range comment.Changes {
		names = append(names, change.Answer)
	}
	return names
}

// The agent edits the page and then says what it did, and the owner's tab may photograph the edit before or after it
// hears the answer. Both times the change is that answer's.
func TestAChangeAndTheAnswerThatMadeItFindEachOtherInEitherOrder(t *testing.T) {
	t.Parallel()
	for name, isAnswerFirst := range map[string]bool{"the change first": false, "the answer first": true} {
		s, _ := newStore(t)
		page := mustOpenPage(t, s, "/x/a.html")
		root := mustComment(t, s, page.ID, NewComment{Body: "root"})
		first := mustSetPhoto(t, s, page.ID, root.ID, "one")
		var answer Comment
		if isAnswerFirst {
			answer = answerOn(t, s, page.ID, root.ID, "two")
		}
		change := mustAddChange(t, s, page.ID, root.ID, changeOf(first.ID, "two"))
		if !isAnswerFirst {
			answer = answerOn(t, s, page.ID, root.ID, "two")
		}
		// A second answer has no claim on a change that is named.
		answerOn(t, s, page.ID, root.ID, "two")
		got := namesOf(t, s, root.ID)
		if !slices.Equal(got, []string{answer.ID}) {
			t.Errorf("%s: %+v is named %v, want %s", name, change, got, answer.ID)
		}
	}
}

func TestAnAnswerDoesNotClaimAChangeThatIsNotItsOwn(t *testing.T) {
	t.Parallel()
	s, _ := newStore(t)
	page := mustOpenPage(t, s, "/x/a.html")
	elsewhere := mustComment(t, s, page.ID, NewComment{Body: "another state"})
	before := mustComment(t, s, page.ID, NewComment{Body: "changed before it was asked"})
	firstOfElsewhere := mustSetPhoto(t, s, page.ID, elsewhere.ID, "one")
	firstOfBefore := mustSetPhoto(t, s, page.ID, before.ID, "one")

	mustAddChange(t, s, page.ID, elsewhere.ID, changeOf(firstOfElsewhere.ID, "two"))
	answerOn(t, s, page.ID, elsewhere.ID, "three")

	answerOn(t, s, page.ID, before.ID, "one")
	mustAddChange(t, s, page.ID, before.ID, changeOf(firstOfBefore.ID, "two"))
	// The change was there before the owner wrote again, so what answers that did not make it.
	mustComment(t, s, page.ID, NewComment{Body: "why?", ParentID: before.ID})
	answerOn(t, s, page.ID, before.ID, "two")

	for name, id := range map[string]string{"an answer on another state": elsewhere.ID, "a change from before": before.ID} {
		got := namesOf(t, s, id)
		if !slices.Equal(got, []string{""}) {
			t.Errorf("%s: named %v", name, got)
		}
	}
}
