package web

import (
	"slices"
	"testing"
)

func TestLimitsAreTheSharedOnes(t *testing.T) {
	t.Parallel()
	limits := Limits()
	if limits.GuestNameRunes != 40 || limits.CommentRunes != 5_000 {
		t.Errorf("name and comment limits: %+v", limits)
	}
	if limits.Anchor != (AnchorLimits{Quote: 2_000, Prefix: 200, Suffix: 200, Selector: 1_000, Text: 200, Frame: 1_000, Tag: 100, Said: 16}) {
		t.Errorf("anchor limits: %+v", limits.Anchor)
	}
	if !slices.Equal(limits.AnchorMeasuredFrom, []string{"piece", "block", "box"}) {
		t.Errorf("what a spot is measured from: %v", limits.AnchorMeasuredFrom)
	}
	if limits.Page != (PageLimits{CommentsPerMinute: 120, CommentsPerPage: 2_000, TabsPerPage: 1_000, CommentsPerGuestPerMinute: 20, CommentsPerGuest: 200, TabsPerGuest: 10}) {
		t.Errorf("page limits: %+v", limits.Page)
	}
}
