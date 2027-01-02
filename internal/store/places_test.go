package store

import (
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
)

const aReading = `[["Total", false, true]]`

func placeOn(source, reading string) *NewPlace {
	return &NewPlace{Source: source, Memory: json.RawMessage(`{"from":0}`), Reading: []byte(reading)}
}

func mustAddVersion(t *testing.T, s *Store, pageID, source string) Version {
	t.Helper()
	version, leftover, err := s.AddVersion(NewVersion{PageID: pageID, HTML: []byte("<p>x</p>"), Source: source})
	if err != nil || leftover != nil {
		t.Fatal(err, leftover)
	}
	return version
}

func readingsOf(t *testing.T, home, pageID string) []string {
	t.Helper()
	entries, err := os.ReadDir(filepath.Join(home, "pages", pageID, "readings"))
	if err != nil {
		t.Fatal(err)
	}
	names := make([]string, 0, len(entries))
	for _, entry := range entries {
		names = append(names, entry.Name())
	}
	return names
}

func TestAPlaceGoesIntoTheCopyOnlyWhenItWasTakenOnTheCopysSource(t *testing.T) {
	t.Parallel()
	s, _ := newStore(t)
	page := mustOpenPage(t, s, "/x/a.html")
	mustAddVersion(t, s, page.ID, "one")
	same := mustComment(t, s, page.ID, NewComment{Body: "same", Place: placeOn("one", aReading)})
	other := mustComment(t, s, page.ID, NewComment{Body: "other", Place: placeOn("two", aReading)})

	live, copied := s.Places(page.ID), s.CopyPlaces(page.ID)
	if len(live) != 2 || live[same.ID].Source != "one" || live[other.ID].Source != "two" {
		t.Errorf("live = %+v", live)
	}
	if len(copied) != 1 || copied[same.ID].Reading != live[same.ID].Reading {
		t.Errorf("copy = %+v", copied)
	}
}

func TestSetPlacesKeepsThemByTheSameRuleAndSkipsWhatOpensNoThread(t *testing.T) {
	t.Parallel()
	s, _ := newStore(t)
	page := mustOpenPage(t, s, "/x/a.html")
	elsewhere := mustOpenPage(t, s, "/x/b.html")
	root := mustComment(t, s, page.ID, NewComment{Body: "root"})
	reply := mustComment(t, s, page.ID, NewComment{Body: "reply", ParentID: root.ID})
	foreign := mustComment(t, s, elsewhere.ID, NewComment{Body: "foreign"})
	mustAddVersion(t, s, page.ID, "one")
	memory := json.RawMessage(`{"from":0}`)
	memories := map[string]json.RawMessage{root.ID: memory, reply.ID: memory, foreign.ID: memory, "c_gone": memory}

	err := s.SetPlaces(page.ID, &NewPlace{Source: "two", Reading: []byte(aReading)}, memories)
	if err != nil {
		t.Fatal(err)
	}
	if len(s.Places(page.ID)) != 1 || s.Places(page.ID)[root.ID].Source != "two" || len(s.CopyPlaces(page.ID)) != 0 {
		t.Errorf("live = %+v, copy = %+v", s.Places(page.ID), s.CopyPlaces(page.ID))
	}
	err = s.SetPlaces(page.ID, &NewPlace{Source: "one", Reading: []byte(aReading)}, memories)
	if err != nil {
		t.Fatal(err)
	}
	if s.CopyPlaces(page.ID)[root.ID].Source != "one" || len(s.Places(elsewhere.ID)) != 0 {
		t.Errorf("copy = %+v, elsewhere = %+v", s.CopyPlaces(page.ID), s.Places(elsewhere.ID))
	}
}

func TestAReplyHasNoPlace(t *testing.T) {
	t.Parallel()
	s, _ := newStore(t)
	page := mustOpenPage(t, s, "/x/a.html")
	root := mustComment(t, s, page.ID, NewComment{Body: "root"})
	_, err := s.AddComment(page.ID, NewComment{Body: "reply", ParentID: root.ID, Author: AuthorUser, Place: placeOn("one", aReading)})
	if !errors.Is(err, ErrPlaceOnReply) || len(s.Threads(page.ID)[0].Replies) != 0 {
		t.Errorf("err = %v", err)
	}
}

func TestAVersionCopiesThePlacesTakenOnItsStateAndSurvivesARestart(t *testing.T) {
	t.Parallel()
	s, home := newStore(t)
	page := mustOpenPage(t, s, "/x/a.html")
	older := mustComment(t, s, page.ID, NewComment{Body: "older", Place: placeOn("one", aReading)})
	newer := mustComment(t, s, page.ID, NewComment{Body: "newer", Place: placeOn("two", aReading)})
	ofTwo := s.PlacesOn(page.ID, "two")
	if len(ofTwo) != 1 || ofTwo[newer.ID].Source != "two" {
		t.Errorf("places on two = %+v", ofTwo)
	}
	version := mustAddVersion(t, s, page.ID, "two")
	copied := s.CopyPlaces(page.ID)
	if version.Source != "two" || len(copied) != 1 || copied[newer.ID].Source != "two" || s.Places(page.ID)[older.ID].Source != "one" {
		t.Fatalf("version = %+v, copy = %+v", version, copied)
	}
	before := snapshot(t, s)
	reopened, err := Open(home, nil)
	if err != nil {
		t.Fatal(err)
	}
	after := snapshot(t, reopened)
	if after != before {
		t.Errorf("after a restart the data is\n%s\nbut was\n%s", after, before)
	}
}

func TestACopyKeepsThePlacesOfTheOneBeforeThatCarryTheirReading(t *testing.T) {
	t.Parallel()
	s, _ := newStore(t)
	page := mustOpenPage(t, s, "/x/a.html")
	one, two, three := strings.Repeat("1", 64), strings.Repeat("2", 64), strings.Repeat("3", 64)
	html := []byte("<p>x</p>")
	carried := mustComment(t, s, page.ID, NewComment{Body: "carries its reading", Place: placeOn(one, aReading)})
	named := mustComment(t, s, page.ID, NewComment{Body: "names the file", Place: fileOn(one, html)})
	again := mustComment(t, s, page.ID, NewComment{Body: "seen again", Place: placeOn(one, aReading)})
	mustAddVersion(t, s, page.ID, one)
	if len(s.CopyPlaces(page.ID)) != 3 {
		t.Fatalf("first copy = %+v", s.CopyPlaces(page.ID))
	}

	draft := map[string]json.RawMessage{carried.ID: json.RawMessage(`{"from":2}`), named.ID: json.RawMessage(`{"from":2}`)}
	err := s.SetPlaces(page.ID, &NewPlace{Source: two, Reading: []byte(aReading)}, draft)
	if err != nil {
		t.Fatal(err)
	}
	seen := map[string]json.RawMessage{again.ID: json.RawMessage(`{"from":3}`)}
	err = s.SetPlaces(page.ID, &NewPlace{Source: three, Reading: []byte(aReading)}, seen)
	if err != nil {
		t.Fatal(err)
	}
	told := s.PlacesOn(page.ID, three)
	mustAddVersion(t, s, page.ID, three)

	copied := s.CopyPlaces(page.ID)
	if !reflect.DeepEqual(copied, told) {
		t.Errorf("the Worker was told %+v, the copy has %+v", told, copied)
	}
	if len(copied) != 2 || copied[carried.ID].Source != one || copied[again.ID].Source != three {
		t.Errorf("copy = %+v, want nothing of the state that was never published", copied)
	}
}

func TestANewCommentsPlaceOnAnotherStateThanTheCopys(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		published string
		guestID   string
		isHeld    bool
		isKept    bool
		isCopied  bool
	}{
		"laptop, nothing published": {isKept: true},
		"link, nothing published":   {guestID: "g", isKept: true},
		"laptop, the copy's state":  {published: "two", isKept: true, isCopied: true},
		"link, the copy's state":    {published: "two", guestID: "g", isKept: true, isCopied: true},
		"laptop, ahead of the copy": {published: "one", isHeld: true, isKept: true},
		"link, the copy before it":  {published: "one", guestID: "g", isKept: true},
	} {
		s, _ := newStore(t)
		page := mustOpenPage(t, s, "/x/a.html")
		if c.published != "" {
			mustAddVersion(t, s, page.ID, c.published)
		}
		input := NewComment{Body: name, GuestID: c.guestID, Shown: "two", Place: placeOn("two", aReading)}
		input.Author = AuthorUser
		if c.guestID != "" {
			input.Author = AuthorGuest
		}
		comment := mustComment(t, s, page.ID, input)
		_, isKept := s.Places(page.ID)[comment.ID]
		_, isCopied := s.CopyPlaces(page.ID)[comment.ID]
		saved, exists := s.Comment(comment.ID)
		if !exists || saved.IsHeld != c.isHeld || isKept != c.isKept || isCopied != c.isCopied {
			t.Errorf("%s: kept %v, copied %v, comment %+v", name, isKept, isCopied, saved)
		}
	}
}

func TestDeletingAThreadDropsItsPlaces(t *testing.T) {
	t.Parallel()
	s, _ := newStore(t)
	page := mustOpenPage(t, s, "/x/a.html")
	gone := mustComment(t, s, page.ID, NewComment{Body: "gone", Place: placeOn("one", aReading)})
	kept := mustComment(t, s, page.ID, NewComment{Body: "kept", Place: placeOn("one", aReading)})
	mustAddVersion(t, s, page.ID, "one")

	err := s.DeleteComment(page.ID, gone.ID)
	if err != nil {
		t.Fatal(err)
	}
	for name, places := range map[string]map[string]Place{"live": s.Places(page.ID), "copy": s.CopyPlaces(page.ID)} {
		_, hasKept := places[kept.ID]
		if len(places) != 1 || !hasKept {
			t.Errorf("%s = %+v", name, places)
		}
	}
}

func TestAReadingIsSavedOnceAndDroppedWhenNothingNamesIt(t *testing.T) {
	t.Parallel()
	s, home := newStore(t)
	page := mustOpenPage(t, s, "/x/a.html")
	first := mustComment(t, s, page.ID, NewComment{Body: "one", Place: placeOn("one", aReading)})
	mustComment(t, s, page.ID, NewComment{Body: "two", Place: placeOn("one", `[ ["Total",false,true] ]`)})
	names := readingsOf(t, home, page.ID)
	if len(names) != 1 {
		t.Fatalf("readings = %v", names)
	}
	id := s.Places(page.ID)[first.ID].Reading
	data, err := s.ReadReading(page.ID, id)
	if err != nil || string(data) != `[["Total",false,true]]` {
		t.Fatalf("reading = %s, %v", data, err)
	}
	mustAddVersion(t, s, page.ID, "one")
	err = s.SetPlaces(page.ID, &NewPlace{Source: "two", Reading: []byte(`[["Sum",false,true]]`)}, map[string]json.RawMessage{first.ID: json.RawMessage(`{}`)})
	if err != nil {
		t.Fatal(err)
	}
	newer := s.Places(page.ID)[first.ID].Reading

	err = s.DropUnusedBlobs(page.ID)
	if err != nil {
		t.Fatal(err)
	}
	want := []string{id + ".json", newer + ".json"}
	slices.Sort(want)
	names = readingsOf(t, home, page.ID)
	if !slices.Equal(names, want) {
		t.Errorf("a version still names the old reading: %v, want %v", names, want)
	}
	mustAddVersion(t, s, page.ID, "two")
	for _, thread := range s.Threads(page.ID) {
		if thread.ID != first.ID {
			err = s.DeleteComment(page.ID, thread.ID)
			if err != nil {
				t.Fatal(err)
			}
		}
	}
	err = s.DropUnusedBlobs(page.ID)
	if err != nil {
		t.Fatal(err)
	}
	names = readingsOf(t, home, page.ID)
	if !slices.Equal(names, []string{newer + ".json"}) {
		t.Errorf("readings = %v, want only the newer one", names)
	}
}

func TestOnlyAReadingsIDReadsOne(t *testing.T) {
	t.Parallel()
	s, _ := newStore(t)
	page := mustOpenPage(t, s, "/x/a.html")
	for _, id := range []string{"", "../page", "abcd", "0000000000000000000000000000000000000000000000000000000000000000"} {
		_, err := s.ReadReading(page.ID, id)
		if !errors.Is(err, ErrNoReading) {
			t.Errorf("%q: %v", id, err)
		}
	}
}

func sourcesOf(t *testing.T, home, pageID string) []string {
	t.Helper()
	entries, err := os.ReadDir(filepath.Join(home, "pages", pageID, "sources"))
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		t.Fatal(err)
	}
	names := make([]string, 0, len(entries))
	for _, entry := range entries {
		names = append(names, entry.Name())
	}
	return names
}

func fileOn(source string, html []byte) *NewPlace {
	return &NewPlace{Source: source, Memory: json.RawMessage(`{"from":0}`), File: "1x2y", HTML: html}
}

func TestTheFileAPlaceNamesIsKeptOnceAndDroppedWhenNothingNamesIt(t *testing.T) {
	t.Parallel()
	s, home := newStore(t)
	page := mustOpenPage(t, s, "/x/a.html")
	source := strings.Repeat("a", 64)
	first := mustComment(t, s, page.ID, NewComment{Body: "one", Place: fileOn(source, []byte("<p>first</p>"))})
	mustComment(t, s, page.ID, NewComment{Body: "two", Place: fileOn(source, []byte("<p>second</p>"))})

	data, err := s.ReadSource(page.ID, source)
	if err != nil || string(data) != "<p>first</p>" || len(sourcesOf(t, home, page.ID)) != 1 {
		t.Fatalf("source = %q, %v, %v", data, err, sourcesOf(t, home, page.ID))
	}
	if s.Places(page.ID)[first.ID].File != "1x2y" || s.Places(page.ID)[first.ID].Reading != "" {
		t.Errorf("place = %+v", s.Places(page.ID)[first.ID])
	}
	err = s.DeleteComment(page.ID, first.ID)
	if err != nil {
		t.Fatal(err)
	}
	err = s.DropUnusedBlobs(page.ID)
	if err != nil || len(sourcesOf(t, home, page.ID)) != 1 {
		t.Fatalf("dropped what a place names: %v %v", err, sourcesOf(t, home, page.ID))
	}
	err = s.SetPlaces(page.ID, &NewPlace{Source: source, Reading: []byte(aReading)}, map[string]json.RawMessage{
		s.Threads(page.ID)[0].ID: json.RawMessage(`{}`),
	})
	if err != nil {
		t.Fatal(err)
	}
	err = s.DropUnusedBlobs(page.ID)
	if err != nil || len(sourcesOf(t, home, page.ID)) != 0 {
		t.Errorf("kept what nothing names: %v %v", err, sourcesOf(t, home, page.ID))
	}
}

func TestWithoutTheFileAPlaceTakesItsCopyOrIsRefused(t *testing.T) {
	t.Parallel()
	s, _ := newStore(t)
	page := mustOpenPage(t, s, "/x/a.html")
	copied, other := strings.Repeat("a", 64), strings.Repeat("b", 64)
	mustAddVersion(t, s, page.ID, copied)

	_, err := s.AddComment(page.ID, NewComment{Body: "lost", Author: AuthorUser, Place: fileOn(other, nil)})
	if !errors.Is(err, ErrNoSource) || len(s.Threads(page.ID)) != 0 {
		t.Errorf("a state nothing has: %v", err)
	}
	mustComment(t, s, page.ID, NewComment{Body: "on the copy", Place: fileOn(copied, nil)})
	data, err := s.ReadSource(page.ID, copied)
	if err != nil || string(data) != "<p>x</p>" {
		t.Errorf("source = %q, %v", data, err)
	}
}

// A link can hear of a copy before fusen has saved it: the comment is kept, without its place.
func TestAGuestsPlaceThatNothingCanBeKeptOfIsLeftOut(t *testing.T) {
	t.Parallel()
	s, _ := newStore(t)
	page := mustOpenPage(t, s, "/x/a.html")

	input := NewComment{Body: "early", Author: AuthorGuest, GuestID: "0123456789abcdef", Place: fileOn(strings.Repeat("a", 64), nil)}
	mustComment(t, s, page.ID, input)

	if len(s.Threads(page.ID)) != 1 || len(s.Places(page.ID)) != 0 {
		t.Errorf("threads %+v, places %+v", s.Threads(page.ID), s.Places(page.ID))
	}
}
