package server

import (
	"net/http/httptest"
	"testing"
)

func TestHandoffQueryReadsTheOwnerAndTreatsAnythingElseAsUnknown(t *testing.T) {
	t.Parallel()
	for owner, want := range map[string]int{"4242": 4242, "": 0, "0": 0, "-5": 0, "abc": 0, "1.5": 0} {
		r := httptest.NewRequestWithContext(t.Context(), "GET", "/api/wait?session=s1&owner="+owner, nil)
		got := handoffQuery(r)
		if got.Owner != want || got.Session != "s1" {
			t.Errorf("owner %q: got %+v, want owner %d", owner, got, want)
		}
	}
}
