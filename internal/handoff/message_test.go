package handoff

import (
	"testing"

	"github.com/souvikinator/fusen/internal/store"
)

func TestDescribeAnchorNamesWhereTheCommentSits(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		anchor string
		want   string
	}{
		{``, wholePage},
		{`{"quote":"p99 spiked"}`, `on the text "p99 spiked"`},
		{`{"selector":"#chart","text":"Latency"}`, "on the element `#chart` (\"Latency\")"},
		{`{"quote":"7 people","frame":"#f-phone"}`, "on the text \"7 people\" inside the frame `#f-phone`"},
		{"{\"selector\":\"h1\",\"frame\":\"#f-`tablet\"}", "on the element `h1` inside the frame `#f-tablet`"},
		{`{"frame":"#f-phone"}`, wholePage},
	} {
		got := describeAnchor(store.Anchor(tc.anchor))
		if got != tc.want {
			t.Errorf("describeAnchor(%s) = %q, want %q", tc.anchor, got, tc.want)
		}
	}
}
