package store

import (
	"cmp"
	"crypto/rand"
	"crypto/subtle"
	"errors"
	"maps"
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
		page.Status = PageReview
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

// RemovePage forgets a page and returns its version files for the caller to delete.
func (s *Store) RemovePage(id string) (versionFiles []string, err error) {
	err = s.write(func(d *state) ([]string, error) {
		if d.Pages[id] == nil {
			return nil, ErrNoPage
		}
		if d.Gists[id] != nil || d.Cloudflare[id] != nil {
			return nil, ErrOnline
		}
		delete(d.Pages, id)
		maps.DeleteFunc(d.Comments, func(_ string, comment *Comment) bool { return comment.PageID == id })
		maps.DeleteFunc(d.Shares, func(_ string, share *Share) bool { return share.PageID == id })
		maps.DeleteFunc(d.Versions, func(_ string, version *Version) bool {
			if version.PageID == id {
				versionFiles = append(versionFiles, version.File)
			}
			return version.PageID == id
		})
		return []string{id}, nil
	})
	return versionFiles, err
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
	var match *Page
	for _, page := range s.data.Pages {
		if subtle.ConstantTimeCompare([]byte(page.ContentKey), []byte(key)) == 1 {
			match = page
		}
	}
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

// SetPageStatus ends or re-opens a review.
func (s *Store) SetPageStatus(id string, status PageStatus) (Page, error) {
	var updated Page
	err := s.write(func(d *state) ([]string, error) {
		page := d.Pages[id]
		if page == nil {
			return nil, ErrNoPage
		}
		page.Status = status
		page.UpdatedAt = d.now()
		updated = *page
		return []string{id}, nil
	})
	return updated, err
}

// UnclaimedPages returns the session-less pages whose file is under cwd, newest first.
func (s *Store) UnclaimedPages(cwd string) []Page {
	if cwd == "" {
		return nil
	}
	unclaimed := s.PagesOfSession("")
	dir := realPath(cwd)
	return slices.DeleteFunc(unclaimed, func(page Page) bool { return !isUnder(realPath(page.File), dir) })
}

// ClaimPages returns a session's pages, claiming unclaimed ones under cwd.
func (s *Store) ClaimPages(session, cwd string) ([]Page, error) {
	unclaimed := s.UnclaimedPages(cwd)
	var pages []Page
	err := s.write(func(d *state) ([]string, error) {
		var claimed []string
		for _, candidate := range unclaimed {
			page := d.Pages[candidate.ID]
			if page != nil && page.Session == "" {
				page.Session = Optional(session)
				claimed = append(claimed, page.ID)
			}
		}
		pages = d.pagesOfSession(session)
		return claimed, nil
	})
	return pages, err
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

func isUnder(file, dir string) bool {
	relative, err := filepath.Rel(dir, file)
	if err != nil {
		return false
	}
	return relative == "." || (relative != ".." && !strings.HasPrefix(relative, ".."+string(filepath.Separator)))
}

func realPath(path string) string {
	abs, err := filepath.Abs(path)
	if err != nil {
		return filepath.Clean(path)
	}
	var missing []string
	for current := abs; ; current = filepath.Dir(current) {
		resolved, err := filepath.EvalSymlinks(current)
		if err == nil {
			slices.Reverse(missing)
			return filepath.Join(append([]string{resolved}, missing...)...)
		}
		parent := filepath.Dir(current)
		if parent == current {
			return abs
		}
		missing = append(missing, filepath.Base(current))
	}
}
