package server

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestGuestAnchorsKeepOnlyWhatTheOverlayReads(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name, in, want string
		isBad          bool
	}{
		{name: "missing", in: ``, want: ``},
		{name: "null", in: `null`, want: ``},
		{name: "a text quote", in: `{"quote":"p99","prefix":"a ","suffix":" b","selector":"main p"}`, want: `{"quote":"p99","prefix":"a ","suffix":" b","selector":"main p"}`},
		{name: "a point on an element", in: `{"selector":"#x","text":"chart","x":0.25,"y":1}`, want: `{"selector":"#x","text":"chart","x":0.25,"y":1}`},
		{name: "invented fields are dropped", in: `{"quote":"q","onclick":"alert(1)","__proto__":{}}`, want: `{"quote":"q"}`},
		{name: "nothing it knows", in: `{"z":1}`, want: ``},
		{name: "a quote that isn't text", in: `{"quote":{"length":1e9}}`, isBad: true},
		{name: "not an object", in: `"body"`, isBad: true},
		{name: "a point outside the element", in: `{"selector":"p","x":7}`, isBad: true},
		{name: "a novel in a quote", in: `{"quote":"` + strings.Repeat("a", 2_001) + `"}`, isBad: true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			got, err := guestAnchor(json.RawMessage(tc.in))
			if tc.isBad {
				if err == nil || statusOf(err) != 400 {
					t.Fatalf("accepted %s as %s (err %v)", tc.in, got, err)
				}
				return
			}
			if err != nil || string(got) != tc.want {
				t.Fatalf("got %s %v, want %s", got, err, tc.want)
			}
		})
	}
}
