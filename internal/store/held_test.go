package store

import "testing"

func TestAThreadTheAuthorStartsOnAStateTheCopyLacksIsHeld(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		published string
		input     NewComment
		isHeld    bool
	}{
		"nothing published":                   {input: NewComment{Shown: "two"}},
		"the copy's state":                    {published: "two", input: NewComment{Shown: "two"}},
		"a state the copy lacks, no place":    {published: "one", input: NewComment{Shown: "two"}, isHeld: true},
		"a state the copy lacks, with one":    {published: "one", input: NewComment{Shown: "two", Place: placeOn("two", aReading)}, isHeld: true},
		"a tab that names no state":           {published: "one"},
		"from a link or the phone, it is not": {published: "one", input: NewComment{Shown: "two", GuestID: "g"}},
	} {
		s, _ := newStore(t)
		page := mustOpenPage(t, s, "/x/a.html")
		if c.published != "" {
			mustAddVersion(t, s, page.ID, c.published)
		}
		c.input.Body, c.input.Author = name, AuthorUser
		comment := mustComment(t, s, page.ID, c.input)
		if comment.IsHeld() != c.isHeld {
			t.Errorf("%s: held %v, want %v (%+v)", name, comment.IsHeld(), c.isHeld, comment)
		}
		reply := mustComment(t, s, page.ID, NewComment{Body: "reply", ParentID: comment.ID, Author: AuthorUser, Shown: "three"})
		if reply.AheadOf != 0 {
			t.Errorf("%s: a reply of the author's is ahead of %d", name, reply.AheadOf)
		}
	}
}

func TestAPublishReleasesTheHeldThreadsThatAreOpen(t *testing.T) {
	t.Parallel()
	for name, publish := range map[string]func(*testing.T, *Store, string){
		"a new copy":        mustPublishAnother,
		"the copy as it is": mustRelease,
	} {
		s, _ := newStore(t)
		page := mustOpenPage(t, s, "/x/a.html")
		mustAddVersion(t, s, page.ID, "one")
		held := func(input NewComment) string {
			input.Body, input.Author, input.Shown = "held", AuthorUser, "two"
			return mustComment(t, s, page.ID, input).ID
		}
		open, resolved, withdrawn := held(NewComment{}), held(NewComment{}), held(NewComment{Withdrawn: true})
		_, err := s.Resolve(page.ID, resolved)
		if err != nil {
			t.Fatal(err)
		}
		isHeld := func(id string) bool {
			comment, _ := s.Comment(id)
			return comment.IsHeld()
		}

		publish(t, s, page.ID)
		if isHeld(open) || !isHeld(resolved) || !isHeld(withdrawn) {
			t.Errorf("%s: held: open %v, resolved %v, withdrawn %v", name, isHeld(open), isHeld(resolved), isHeld(withdrawn))
		}
		_, err = s.Reopen(page.ID, resolved)
		if err != nil || !isHeld(resolved) {
			t.Errorf("%s: reopening: held %v, %v", name, isHeld(resolved), err)
		}
		publish(t, s, page.ID)
		if isHeld(resolved) {
			t.Errorf("%s: a reopened thread is still held after a publish", name)
		}
	}
}

func mustPublishAnother(t *testing.T, s *Store, pageID string) {
	t.Helper()
	mustAddVersion(t, s, pageID, "two")
}

func mustRelease(t *testing.T, s *Store, pageID string) {
	t.Helper()
	err := s.ReleaseHeld(pageID)
	if err != nil {
		t.Fatal(err)
	}
}
