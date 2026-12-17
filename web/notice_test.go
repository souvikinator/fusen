package web

import (
	"strings"
	"testing"
)

func TestNoticeLinksToTheWebsite(t *testing.T) {
	t.Parallel()
	page := string(Notice("https://fusen.example/?a=1&b=2", "This link has expired", "Ask whoever shared it for a new one."))
	for _, want := range []string{
		"<title>This link has expired · fusen</title>",
		"<h1>This link has expired</h1>",
		"<p>Ask whoever shared it for a new one.</p>",
		`<a class="go" href="https://fusen.example/?a=1&amp;b=2">See how fusen works</a>`,
		"--card:#ffffff;",
	} {
		if !strings.Contains(page, want) {
			t.Errorf("the page is missing %q:\n%s", want, page)
		}
	}
	if strings.Contains(page, "{{") {
		t.Errorf("the page has a slot left unfilled:\n%s", page)
	}
}

func TestNoticeWithoutAWebsiteLeavesOutThePartAboutFusen(t *testing.T) {
	t.Parallel()
	page := string(Notice("", "This link doesn't work", "Ask whoever shared it for a new one."))
	for _, gone := range []string{"See how fusen works", "lets you and your team", "{{"} {
		if strings.Contains(page, gone) {
			t.Errorf("the page still has %q:\n%s", gone, page)
		}
	}
	if !strings.Contains(page, "<h1>This link doesn&#39;t work</h1>") {
		t.Errorf("the heading is missing:\n%s", page)
	}
}

func TestNoticeEscapesItsWords(t *testing.T) {
	t.Parallel()
	page := string(Notice("", "<b>gone</b>", "a & b"))
	if !strings.Contains(page, "<h1>&lt;b&gt;gone&lt;/b&gt;</h1>") || !strings.Contains(page, "<p>a &amp; b</p>") {
		t.Errorf("the words are not escaped:\n%s", page)
	}
}

func TestNoticeTemplateLeavesTheWordsToTheWorker(t *testing.T) {
	t.Parallel()
	page := NoticeTemplate("https://fusen.example/")
	if !strings.Contains(page, "<h1>{{heading}}</h1>") || !strings.Contains(page, "<p>{{line}}</p>") {
		t.Errorf("the Worker's slots are gone:\n%s", page)
	}
	if strings.Contains(page, "{{palette}}") || strings.Contains(page, "{{site}}") {
		t.Errorf("the colours or the website are not filled in:\n%s", page)
	}
}
