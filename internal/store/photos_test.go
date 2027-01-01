package store

import (
	"errors"
	"os"
	"path/filepath"
	"slices"
	"testing"
)

func photoOf(image string) NewPhoto {
	return NewPhoto{
		Image: []byte(image),
		Width: 520, Height: 312, Mark: Box{X: 0.1, Y: 0.2, Width: 0.3, Height: 0.4},
		Lines: []Box{{X: 0.1, Y: 0.2, Width: 0.3, Height: 0.1}}, Shows: "abc",
	}
}

func photosIn(t *testing.T, home, pageID string) []string {
	t.Helper()
	entries, err := os.ReadDir(filepath.Join(home, "pages", pageID, "photos"))
	if err != nil {
		t.Fatal(err)
	}
	names := make([]string, 0, len(entries))
	for _, entry := range entries {
		names = append(names, entry.Name())
	}
	return names
}

func mustSetPhoto(t *testing.T, s *Store, pageID, commentID, image string) *Photo {
	t.Helper()
	err := s.SetPhoto(pageID, commentID, photoOf(image))
	if err != nil {
		t.Fatal(err)
	}
	comment, _ := s.Comment(commentID)
	return comment.Photo
}

func TestOnlyAFirstMessageTakesAPhotoAndOnlyOne(t *testing.T) {
	t.Parallel()
	s, _ := newStore(t)
	page := mustOpenPage(t, s, "/x/a.html")
	elsewhere := mustOpenPage(t, s, "/x/b.html")
	root := mustComment(t, s, page.ID, NewComment{Body: "root"})
	mine := mustComment(t, s, page.ID, NewComment{Body: "mine", ParentID: root.ID})
	answer := mustComment(t, s, page.ID, NewComment{Body: "done", ParentID: root.ID, Author: AuthorAgent})
	guests := mustComment(t, s, page.ID, NewComment{Body: "hi", Author: AuthorGuest, GuestID: "g"})

	first := mustSetPhoto(t, s, page.ID, root.ID, "one")
	mustSetPhoto(t, s, page.ID, guests.ID, "three")
	data, err := s.ReadPhoto(page.ID, first.ID)
	if err != nil || string(data) != "one" || first.Width != 520 || first.Shows != "abc" {
		t.Fatalf("photo = %+v, %q, %v", first, data, err)
	}
	for name, c := range map[string]struct {
		pageID, commentID string
		want              error
	}{
		"a reply of the owner's": {page.ID, mine.ID, ErrNoPhotoHere},
		"an answer":              {page.ID, answer.ID, ErrNoPhotoHere},
		"a second photo":         {page.ID, root.ID, ErrPhotoTaken},
		"another page":           {elsewhere.ID, root.ID, ErrNoComment},
		"no such comment":        {page.ID, "c_gone", ErrNoComment},
	} {
		err = s.SetPhoto(c.pageID, c.commentID, photoOf("other"))
		if !errors.Is(err, c.want) {
			t.Errorf("%s: %v, want %v", name, err, c.want)
		}
	}
	kept, _ := s.Comment(root.ID)
	if kept.Photo.ID != first.ID {
		t.Errorf("the first photo was replaced by %s", kept.Photo.ID)
	}
}

func TestALinkAttachesAPhotoOnlyToItsOwnFirstMessage(t *testing.T) {
	t.Parallel()
	s, _ := newStore(t)
	page := mustOpenPage(t, s, "/x/a.html")
	elsewhere := mustOpenPage(t, s, "/x/b.html")
	mine := mustComment(t, s, page.ID, NewComment{Body: "mine", Author: AuthorGuest, GuestID: "g"})
	theirs := mustComment(t, s, page.ID, NewComment{Body: "theirs", Author: AuthorGuest, GuestID: "h"})
	owners := mustComment(t, s, page.ID, NewComment{Body: "owner's"})
	reply := mustComment(t, s, page.ID, NewComment{Body: "reply", ParentID: mine.ID, Author: AuthorGuest, GuestID: "g"})

	for name, c := range map[string]struct {
		pageID, commentID string
	}{
		"someone else's":  {page.ID, theirs.ID},
		"the owner's":     {page.ID, owners.ID},
		"a reply":         {page.ID, reply.ID},
		"another page":    {elsewhere.ID, mine.ID},
		"no such comment": {page.ID, "c_gone"},
	} {
		err := s.SetPhotoBy(c.pageID, "g", c.commentID, photoOf("other"))
		if !errors.Is(err, ErrNoComment) {
			t.Errorf("%s: %v, want %v", name, err, ErrNoComment)
		}
	}
	err := s.SetPhotoBy(page.ID, "g", mine.ID, photoOf("one"))
	if err != nil {
		t.Fatal(err)
	}
	err = s.SetPhotoBy(page.ID, "g", mine.ID, photoOf("two"))
	if !errors.Is(err, ErrPhotoTaken) {
		t.Errorf("a second photo: %v", err)
	}
	kept, _ := s.Comment(mine.ID)
	if kept.Photo == nil {
		t.Error("no photo was kept")
	}
}

func TestAPhotoBlobIsSavedOnceAndDroppedWhenNoCommentHasIt(t *testing.T) {
	t.Parallel()
	s, home := newStore(t)
	page := mustOpenPage(t, s, "/x/a.html")
	gone := mustComment(t, s, page.ID, NewComment{Body: "gone"})
	kept := mustComment(t, s, page.ID, NewComment{Body: "kept"})
	twin := mustComment(t, s, page.ID, NewComment{Body: "twin"})
	answer := mustComment(t, s, page.ID, NewComment{Body: "done", ParentID: kept.ID, Author: AuthorAgent})
	alone := mustSetPhoto(t, s, page.ID, gone.ID, "gone")
	shared := mustSetPhoto(t, s, page.ID, kept.ID, "same")
	mustSetPhoto(t, s, page.ID, twin.ID, "same")
	answered := mustAddChange(t, s, page.ID, kept.ID, changeOf(shared.ID, "after"))
	want := []string{alone.ID, shared.ID, answered.Photo.ID}
	slices.Sort(want)
	names := photosIn(t, home, page.ID)
	if !slices.Equal(names, want) {
		t.Fatalf("photos = %v, want %v", names, want)
	}
	for _, id := range []string{gone.ID, twin.ID, answer.ID} {
		err := s.DeleteComment(page.ID, id)
		if err != nil {
			t.Fatal(err)
		}
	}
	err := s.DropUnusedBlobs(page.ID)
	if err != nil {
		t.Fatal(err)
	}
	names = photosIn(t, home, page.ID)
	// The change stays in its thread, also with the answer that made it gone.
	left := []string{shared.ID, answered.Photo.ID}
	slices.Sort(left)
	if !slices.Equal(names, left) {
		t.Errorf("photos = %v, want only the one in use", names)
	}
}

func TestAWithdrawnMessageLosesItsPhoto(t *testing.T) {
	t.Parallel()
	s, _ := newStore(t)
	page := mustOpenPage(t, s, "/x/a.html")
	root := mustComment(t, s, page.ID, NewComment{Body: "hi", Author: AuthorGuest, GuestID: "g"})
	mustComment(t, s, page.ID, NewComment{Body: "reply", ParentID: root.ID})
	first := mustSetPhoto(t, s, page.ID, root.ID, "one")
	mustAddChange(t, s, page.ID, root.ID, changeOf(first.ID, "two"))

	err := s.DeleteCommentBy(page.ID, "g", root.ID)
	if err != nil {
		t.Fatal(err)
	}
	withdrawn, _ := s.Comment(root.ID)
	if !withdrawn.Withdrawn || withdrawn.Photo != nil || len(withdrawn.Changes) != 0 {
		t.Errorf("withdrawn = %+v", withdrawn)
	}
	err = s.SetPhoto(page.ID, root.ID, photoOf("two"))
	if !errors.Is(err, ErrNoPhotoHere) {
		t.Errorf("a photo on a withdrawn message: %v", err)
	}
}

func TestPhotosSurviveARestart(t *testing.T) {
	t.Parallel()
	s, home := newStore(t)
	page := mustOpenPage(t, s, "/x/a.html")
	comment := mustComment(t, s, page.ID, NewComment{Body: "x"})
	mustSetPhoto(t, s, page.ID, comment.ID, "one")
	before := snapshot(t, s)
	reopened, err := Open(home, nil)
	if err != nil {
		t.Fatal(err)
	}
	after := snapshot(t, reopened)
	if after != before {
		t.Errorf("after a restart the data is\n%s\nbut was\n%s", after, before)
	}
	saved, _ := reopened.Comment(comment.ID)
	if saved.Photo == nil || len(saved.Photo.Lines) != 1 || saved.Photo.Mark.Height != 0.4 {
		t.Errorf("photo = %+v", saved.Photo)
	}
}

func TestOnlyAPhotosIDReadsOne(t *testing.T) {
	t.Parallel()
	s, _ := newStore(t)
	page := mustOpenPage(t, s, "/x/a.html")
	for _, id := range []string{"", "../page.json", "abcd", "0000000000000000000000000000000000000000000000000000000000000000"} {
		_, err := s.ReadPhoto(page.ID, id)
		if !errors.Is(err, ErrNoPhoto) {
			t.Errorf("%q: %v", id, err)
		}
	}
}
