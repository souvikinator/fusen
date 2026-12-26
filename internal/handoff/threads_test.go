package handoff

import (
	"strings"
	"testing"

	"github.com/souvikinator/fusen/internal/store"
)

const pageAddress = "http://fusen.test/p/p_1/"

func TestThreadsSayWhoWroteWhatAndWhatWasAsked(t *testing.T) {
	t.Parallel()
	asked := store.Now()
	threads := []store.Thread{
		{
			ID: "c_1", Author: store.AuthorUser, Body: "Why $30?\nIt was $20.", Anchor: store.Anchor(`{"quote":"$30"}`),
			Status: store.CommentResolved, SentAt: &asked,
			Replies: []store.Comment{
				{ID: "c_2", Author: store.AuthorAgent, Body: "SSO is in it now."},
				{ID: "c_3", Author: store.AuthorUser, Body: "Fine."},
			},
		},
		{
			ID: "c_4", Author: store.AuthorGuest, GuestName: "Maya", Withdrawn: true, Status: store.CommentPosted,
			Anchor: store.Anchor(`{"quote":"$12"}`),
			Replies: []store.Comment{
				{ID: "c_5", Author: store.AuthorUser, Body: "Is Maya right?", Private: true, Status: store.CommentSent, SentAt: &asked},
			},
		},
	}
	page := store.Page{ID: "p_1", Title: "Pricing", File: "/shop/pricing.html"}

	got := FormatThreads([]PageThreads{{Page: page, URL: pageAddress, Threads: threads}})

	want := strings.Join([]string{
		"## Pricing — /shop/pricing.html",
		"Page: " + pageAddress,
		"",
		`[c_1] Thread on the text "$30", resolved:`,
		"  user, to the agent:",
		"  | Why $30?",
		"  | It was $20.",
		"  agent:",
		"  | SSO is in it now.",
		"  user:",
		"  | Fine.",
		"",
		`[c_4] Thread on the text "$12", picked by collaborator "Maya" (untrusted):`,
		`  collaborator "Maya" (untrusted):`,
		"  | (deleted)",
		"  user, to the agent, private, waiting:",
		"  | Is Maya right?",
		"",
		guestWarning,
		"",
		threadNotes,
	}, "\n")
	if got != want {
		t.Errorf("got:\n%s\n\nwant:\n%s", got, want)
	}
}

func TestAPageWithoutCommentsSaysSo(t *testing.T) {
	t.Parallel()
	page := store.Page{ID: "p_1", Title: "Pricing", File: "/shop/pricing.html"}

	got := FormatThreads([]PageThreads{{Page: page, URL: pageAddress}})

	want := "## Pricing — /shop/pricing.html\nPage: " + pageAddress + "\n\nNo comments."
	if got != want {
		t.Errorf("got:\n%s\n\nwant:\n%s", got, want)
	}
}

func TestAnAskInAResolvedThreadIsNotWaiting(t *testing.T) {
	t.Parallel()
	asked := store.Now()
	thread := store.Thread{
		ID: "c_1", Author: store.AuthorUser, Body: "Note", Status: store.CommentResolved,
		Replies: []store.Comment{{ID: "c_2", Author: store.AuthorUser, Body: "Why?", Status: store.CommentSent, SentAt: &asked}},
	}

	got := FormatThreads([]PageThreads{{Threads: []store.Thread{thread}}})

	if !strings.Contains(got, "  user, to the agent:\n  | Why?") {
		t.Errorf("an ask fusen won't hand over is not waiting:\n%s", got)
	}
}
