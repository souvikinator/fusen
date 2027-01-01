package store

import (
	"encoding/json"
	"testing"
)

const anotherReading = `[["Sum",false,true]]`

// stoodOnTwo is where a thing stood on state two.
func stoodOnTwo() *NewPlace {
	return &NewPlace{Source: "two", Memory: json.RawMessage(`{"stood":{}}`), Reading: []byte(anotherReading)}
}

// mustStand says where the things of these comments stood.
func mustStand(t *testing.T, s *Store, pageID string, taken *NewPlace, comments ...string) {
	t.Helper()
	memories := map[string]json.RawMessage{}
	for _, id := range comments {
		memories[id] = taken.Memory
	}
	err := s.SetStood(pageID, taken, memories)
	if err != nil {
		t.Fatal(err)
	}
}

func TestWhereAThingStoodIsKeptBesideItsPlaceOnAnotherState(t *testing.T) {
	t.Parallel()
	s, home := newStore(t)
	page := mustOpenPage(t, s, "/x/a.html")
	placed := mustComment(t, s, page.ID, NewComment{Body: "placed", Place: placeOn("one", aReading)})
	bare := mustComment(t, s, page.ID, NewComment{Body: "no place"})
	same := mustComment(t, s, page.ID, NewComment{Body: "same state", Place: placeOn("two", aReading)})

	mustStand(t, s, page.ID, stoodOnTwo(), placed.ID, bare.ID, same.ID, "c_gone")
	places := s.Places(page.ID)
	kept := places[placed.ID]
	if len(places) != 2 || kept.Source != "one" || kept.Stood == nil || kept.Stood.Source != "two" || kept.Stood.Reading == "" {
		t.Fatalf("places = %+v", places)
	}
	if places[same.ID].Stood != nil || len(s.CopyPlaces(page.ID)) != 0 {
		t.Errorf("places = %+v, copy = %+v", places, s.CopyPlaces(page.ID))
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
	err = reopened.SetPlaces(page.ID, placeOn("three", aReading), map[string]json.RawMessage{placed.ID: json.RawMessage(`{}`)})
	if err != nil {
		t.Fatal(err)
	}
	if reopened.Places(page.ID)[placed.ID].Stood != nil {
		t.Errorf("a place taken again kept where the thing stood: %+v", reopened.Places(page.ID)[placed.ID])
	}
}

func TestACopyHasWhereAThingStoodOnItsState(t *testing.T) {
	t.Parallel()
	s, _ := newStore(t)
	page := mustOpenPage(t, s, "/x/a.html")
	comment := mustComment(t, s, page.ID, NewComment{Body: "gone", Place: placeOn("one", aReading)})
	mustStand(t, s, page.ID, stoodOnTwo(), comment.ID)
	stood := *s.Places(page.ID)[comment.ID].Stood

	ofTwo := s.PlacesOn(page.ID, "two")
	mustAddVersion(t, s, page.ID, "two")
	copied := s.CopyPlaces(page.ID)[comment.ID]
	for _, place := range []Place{ofTwo[comment.ID], copied} {
		if place.Source != "two" || place.Reading != stood.Reading || string(place.Memory) != `{"stood":{}}` || place.Stood != nil {
			t.Errorf("place of the copy = %+v", place)
		}
	}
	// A copy of the state the thing was seen on has the thing's own place, and nothing of where it stood on another.
	mustAddVersion(t, s, page.ID, "one")
	copied = s.CopyPlaces(page.ID)[comment.ID]
	if copied.Source != "one" || copied.Stood != nil {
		t.Errorf("copy = %+v", copied)
	}
}

func TestWhereAThingStoodOnTheCopysStateGoesOntoTheCopyAtOnce(t *testing.T) {
	t.Parallel()
	s, _ := newStore(t)
	page := mustOpenPage(t, s, "/x/a.html")
	comment := mustComment(t, s, page.ID, NewComment{Body: "gone", Place: placeOn("one", aReading)})
	mustAddVersion(t, s, page.ID, "two")

	mustStand(t, s, page.ID, stoodOnTwo(), comment.ID)
	copied := s.CopyPlaces(page.ID)
	if len(copied) != 1 || copied[comment.ID].Source != "two" || copied[comment.ID].Stood != nil {
		t.Errorf("copy = %+v", copied)
	}
}

func TestTheReadingOfWhereAThingStoodIsKeptWhileAPlaceNamesIt(t *testing.T) {
	t.Parallel()
	s, home := newStore(t)
	page := mustOpenPage(t, s, "/x/a.html")
	comment := mustComment(t, s, page.ID, NewComment{Body: "gone", Place: placeOn("one", aReading)})
	mustStand(t, s, page.ID, stoodOnTwo(), comment.ID)

	err := s.DropUnusedBlobs(page.ID)
	if err != nil || len(readingsOf(t, home, page.ID)) != 2 {
		t.Fatalf("dropped what a place names: %v %v", err, readingsOf(t, home, page.ID))
	}
	err = s.SetPlaces(page.ID, placeOn("three", aReading), map[string]json.RawMessage{comment.ID: json.RawMessage(`{}`)})
	if err != nil {
		t.Fatal(err)
	}
	err = s.DropUnusedBlobs(page.ID)
	if err != nil || len(readingsOf(t, home, page.ID)) != 1 {
		t.Errorf("kept what nothing names: %v %v", err, readingsOf(t, home, page.ID))
	}
}

// Where a thing stood is shown on its own state only, and nothing is found from it later: the state is not kept.
func TestWhereAThingStoodNamesItsFileAndKeepsNone(t *testing.T) {
	t.Parallel()
	s, home := newStore(t)
	page := mustOpenPage(t, s, "/x/a.html")
	comment := mustComment(t, s, page.ID, NewComment{Body: "gone", Place: placeOn("one", aReading)})
	taken := fileOn("two", []byte("<p>two</p>"))

	mustStand(t, s, page.ID, taken, comment.ID)
	stood := s.Places(page.ID)[comment.ID].Stood
	if stood == nil || stood.File != taken.File || stood.Reading != "" || len(sourcesOf(t, home, page.ID)) != 0 {
		t.Errorf("stood = %+v, sources = %v", stood, sourcesOf(t, home, page.ID))
	}
}
