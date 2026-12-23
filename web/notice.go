package web

import (
	_ "embed"
	"html"
	"strings"
)

//go:embed notice.html
var notice string

// NoticeTemplate is the dead link page with {{heading}} and {{line}} left for the Worker to fill.
func NoticeTemplate(site string) string {
	page := notice
	if site == "" {
		before, rest, found := strings.Cut(page, "<!--site-->")
		if !found {
			panic("web: notice.html has no <!--site--> marker")
		}
		_, after, found := strings.Cut(rest, "<!--/site-->")
		if !found {
			panic("web: notice.html has no <!--/site--> marker")
		}
		page = before + after
	}
	return strings.NewReplacer("{{palette}}", Palette(), "{{site}}", html.EscapeString(site)).Replace(page)
}

// Notice is the page a dead share link shows.
func Notice(site, heading, line string) []byte {
	page := strings.NewReplacer("{{heading}}", html.EscapeString(heading), "{{line}}", html.EscapeString(line))
	return []byte(page.Replace(NoticeTemplate(site)))
}
