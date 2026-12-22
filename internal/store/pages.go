package store

import (
	"cmp"
	"crypto/rand"
	"errors"
	"path/filepath"
	"slices"
	"strings"
)

// OpenRequest is what `fusen open` sends; empty fields keep the page's values.
type OpenRequest struct {
	File    string `json:"file"`
	Cwd     string `json:"cwd"`
	Session string `json:"session"`
	Agent   string `json:"agent"`
	Title   string `json:"title"`
}

// OpenPage puts a file under review, reusing its page if it has one.
func (s *Store) OpenPage(req OpenRequest) (Page, error) {
	var opened Page
	err := s.write(func(d *state) ([]string, error) {
		page := d.pageForFile(req.File)
		if page == nil {
			page = &Page{
				ID:         newID("p", func(id string) bool { return d.Pages[id] != nil }),
				File:       req.File,
				Cwd:        filepath.Dir(req.File),
				Title:      filepath.Base(req.File),
				CreatedAt:  d.now(),
				ContentKey: rand.Text(),
			}
			d.Pages[page.ID] = page
		}
		page.UpdatedAt = d.now()
		page.Cwd = cmp.Or(req.Cwd, page.Cwd)
		page.Session = Optional(cmp.Or(req.Session, string(page.Session)))
		page.Agent = Optional(cmp.Or(req.Agent, string(page.Agent)))
		page.Title = cmp.Or(req.Title, page.Title)
		opened = *page
		return []string{page.ID}, nil
	})
	return opened, err
}

func (d *state) pageForFile(file string) *Page {
	for _, page := range d.Pages {
		if page.File == file {
			return page
		}
	}
	return nil
}

// ErrOnline means a page can't be removed while it is published online.
var ErrOnline = errors.New("this page is still published online; take it down from the Share panel first")

// RemovePage forgets a page and deletes its folder, with its comments and version files.
func (s *Store) RemovePage(id string) error {
	return s.write(func(d *state) ([]string, error) {
		if d.Pages[id] == nil {
			return nil, ErrNoPage
		}
		if d.Gists[id] != nil || d.Cloudflare[id] != nil {
			return nil, ErrOnline
		}
		d.dropPage(id)
		return []string{id}, nil
	})
}

// Page returns the page with this id.
func (s *Store) Page(id string) (Page, bool) {
	return lookup(s, pagesOf, id)
}

// PageByContentKey finds the page served under key, comparing in constant time.
func (s *Store) PageByContentKey(key string) (Page, bool) {
	if key == "" {
		return Page{}, false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	match := matchSecret(s.data.Pages, func(page *Page) string { return page.ContentKey }, key)
	if match == nil {
		return Page{}, false
	}
	return *match, true
}

// Pages returns every page, most recently updated first.
func (s *Store) Pages() []Page {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.data.sortedPages()
}

func (d *state) sortedPages() []Page {
	pages := make([]Page, 0, len(d.Pages))
	for _, page := range d.Pages {
		pages = append(pages, *page)
	}
	slices.SortFunc(pages, func(a, b Page) int {
		return cmp.Or(b.UpdatedAt.Compare(a.UpdatedAt.Time), strings.Compare(a.ID, b.ID))
	})
	return pages
}

// PagesOfSession returns the pages a session owns, most recently updated first.
func (s *Store) PagesOfSession(session string) []Page {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.data.pagesOfSession(session)
}

func (d *state) pagesOfSession(session string) []Page {
	var pages []Page
	for _, page := range d.sortedPages() {
		if string(page.Session) == session {
			pages = append(pages, page)
		}
	}
	return pages
}
