package server

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestHandoffQueryReadsTheOwnerAndTreatsAnythingElseAsUnknown(t *testing.T) {
	t.Parallel()
	for owner, want := range map[string]int{"4242": 4242, "": 0, "0": 0, "-5": 0, "abc": 0, "1.5": 0} {
		r := httptest.NewRequestWithContext(t.Context(), "GET", "/api/wait?session=s1&owner="+owner, nil)
		got, err := handoffQuery(r)
		if err != nil {
			t.Fatal(err)
		}
		if got.Owner != want || got.Session != "s1" {
			t.Errorf("owner %q: got %+v, want owner %d", owner, got, want)
		}
	}
}

func TestHandoffRoutesRejectARequestWithNoSession(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	for _, request := range []struct{ method, path string }{
		{"GET", "/api/wait?timeout=1"},
		{"GET", "/api/pending"},
		{"POST", "/api/turn-started"},
		{"POST", "/api/turn-ended"},
	} {
		status := h.do(request.method, request.path, nil, nil)
		if status != http.StatusBadRequest {
			t.Errorf("%s %s without a session: %d", request.method, request.path, status)
		}
	}
}
