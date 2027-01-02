package store

import (
	"errors"
	"slices"
	"testing"
)

func changeOf(after, image string) NewChange {
	photo := photoOf(image)
	photo.Source = "two"
	return NewChange{NewPhoto: photo, After: after}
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
	if change.Photo.Source != "two" || change.Answer != "" || !change.Photo.IsHeld || change.CreatedAt.IsZero() {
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

// told are the photos links get of a thread, by what each says, and the states they are of.
func told(t *testing.T, s *Store, commentID string) []string {
	t.Helper()
	comment, _ := s.Comment(commentID)
	first, changes := comment.ToldPhotos()
	photos := []string{}
	if first != nil {
		photos = append(photos, first.Says+" on "+first.Source)
	}
	for _, change := range changes {
		if change.Photo.IsHeld || change.Photo.OnCopy != nil {
			t.Errorf("links are told of %+v", change.Photo)
		}
		photos = append(photos, change.Photo.Says+" on "+change.Photo.Source)
	}
	return photos
}

func TestLinksGetPhotosOfPublishedStatesAlone(t *testing.T) {
	t.Parallel()
	// Each step is a state that is published, or one photographed: what the thing says on it.
	type step struct{ says, on, published string }
	for name, c := range map[string]struct {
		steps []step
		want  []string
	}{
		"nothing published":                     {[]step{{says: "$10", on: "a"}, {says: "$12", on: "b"}}, []string{}},
		"a comment on the copy":                 {[]step{{published: "a"}, {says: "$10", on: "a"}}, []string{"$10 on a"}},
		"a draft is published as it is":         {[]step{{published: "a"}, {says: "$10", on: "a"}, {says: "$12", on: "b"}, {published: "b"}}, []string{"$10 on a", "$12 on b"}},
		"a draft in between never goes out":     {[]step{{published: "a"}, {says: "$10", on: "a"}, {says: "$12", on: "b"}, {says: "$15", on: "c"}, {published: "c"}}, []string{"$10 on a", "$15 on c"}},
		"another edit follows the change":       {[]step{{published: "a"}, {says: "$10", on: "a"}, {says: "$12", on: "b"}, {published: "c"}}, []string{"$10 on a"}},
		"and the thing is taken again":          {[]step{{published: "a"}, {says: "$10", on: "a"}, {says: "$12", on: "b"}, {published: "c"}, {says: "$12", on: "c"}}, []string{"$10 on a", "$12 on c"}},
		"it is put back before the publish":     {[]step{{published: "a"}, {says: "$10", on: "a"}, {says: "$12", on: "b"}, {says: "$10", on: "c"}, {published: "c"}}, []string{"$10 on a"}},
		"a comment on a draft, as it was":       {[]step{{says: "$10", on: "a"}, {published: "b"}, {says: "$10", on: "b"}}, []string{"$10 on b"}},
		"a comment on a draft that changed":     {[]step{{says: "$10", on: "a"}, {says: "$12", on: "b"}, {published: "b"}}, []string{}},
		"a photo of a copy stays with a newer":  {[]step{{published: "a"}, {says: "$10", on: "a"}, {says: "$12", on: "b"}, {published: "b"}, {published: "c"}}, []string{"$10 on a", "$12 on b"}},
		"an earlier draft is published at last": {[]step{{published: "a"}, {says: "$10", on: "a"}, {says: "$12", on: "b"}, {published: "c"}, {says: "$12", on: "c"}, {published: "b"}}, []string{"$10 on a", "$12 on b"}},
	} {
		s, _ := newStore(t)
		page := mustOpenPage(t, s, "/x/a.html")
		root := mustComment(t, s, page.ID, NewComment{Body: "root"})
		for _, step := range c.steps {
			if step.published != "" {
				mustAddVersion(t, s, page.ID, step.published)
				continue
			}
			photo := photoOf(step.says + step.on)
			photo.Says, photo.Source = step.says, step.on
			comment, _ := s.Comment(root.ID)
			var err error
			if comment.Photo == nil {
				err = s.SetPhoto(page.ID, root.ID, photo)
			} else {
				err = s.AddChange(page.ID, root.ID, NewChange{NewPhoto: photo, After: comment.latestPhoto().ID})
			}
			if err != nil {
				t.Fatalf("%s: %v", name, err)
			}
		}
		got := told(t, s, root.ID)
		if !slices.Equal(got, c.want) {
			t.Errorf("%s: links get %v, want %v", name, got, c.want)
		}
	}
}

// The owner's own photo stays: a restyled thing says the same, and the photo is what shows how it looked.
func TestAPhotoForLinksIsKeptBesideTheOwnersOnce(t *testing.T) {
	t.Parallel()
	s, _ := newStore(t)
	page := mustOpenPage(t, s, "/x/a.html")
	root := mustComment(t, s, page.ID, NewComment{Body: "root"})
	first := mustSetPhoto(t, s, page.ID, root.ID, "one")
	mustAddVersion(t, s, page.ID, "two")
	again := changeOf(first.ID, "two")
	again.Says = first.Says

	err := s.AddChange(page.ID, root.ID, again)
	if err != nil {
		t.Fatal(err)
	}
	comment, _ := s.Comment(root.ID)
	if comment.Photo.ID != first.ID || comment.Photo.OnCopy == nil || len(comment.Changes) != 0 {
		t.Fatalf("kept %+v, %d changes", comment.Photo, len(comment.Changes))
	}
	again.Image = []byte("of another tab")
	err = s.AddChange(page.ID, root.ID, again)
	if !errors.Is(err, ErrPhotoTaken) {
		t.Errorf("another tab's: %v", err)
	}
	err = s.DropUnusedBlobs(page.ID)
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{first.ID, comment.Photo.OnCopy.ID} {
		_, err = s.ReadPhoto(page.ID, id)
		if err != nil {
			t.Errorf("photo %s: %v", id, err)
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
